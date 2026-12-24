import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { emailSetupInput } from "@repo/contract/email-contract";
import type { EmailStatus } from "@repo/domain/integrations";
import { unreachable } from "@repo/domain/errors";
import { jsonValueSchema } from "@repo/domain/json";
import { noteCompanyEvent } from "../company/events.ts";
import { touchContact } from "./contacts.ts";
import { appendJsonl, readJsonFile, readJsonlTail, writeJsonFile } from "../lib/fs.ts";
import { HttpError, fetchOk } from "../lib/http.ts";
import { report } from "../lib/report.ts";
import { answering } from "../lib/vendor-call.ts";
import type { KeyKept } from "../lib/vendor-call.ts";
import { inboxDir, inboxMailFile, mailDir, rootDir, sentMailFile } from "../paths.ts";
import { RefusalError } from "../refusal.ts";
import * as store from "../store/store.ts";
import { RESEND_API_KEY } from "../vault/names.ts";
import { deleteSecret, getSecret, setSecret } from "../vault/vault.ts";

const RESEND_API = "https://api.resend.com";
const CALL_TIMEOUT_MS = 15_000;
const MAIL_ID = /^[\w-]{1,100}$/u;

/** How often the company's inbox is read for new mail. */
export const INBOX_READ_MS = 5 * 60_000;

const MAIL_TEXT_MAX = 8000;

const configFile = () => path.join(rootDir(), "email.json");

const ConfigSchema = z.object({
  from: z.string().min(3),
  inbox: z.string().nullable(),
  since: z.number(),
});

type EmailConfig = z.infer<typeof ConfigSchema>;

const config = () => readJsonFile(configFile(), ConfigSchema);

/** The key and who the company sends as, or null while either is missing. */
export const emailCredential = () => {
  const key = getSecret(RESEND_API_KEY);
  const saved = config();

  return key && saved ? { ...saved, key } : null;
};

export type EmailCredential = EmailConfig & { key: string };

export const emailStatus = (): EmailStatus => {
  const key = getSecret(RESEND_API_KEY);
  const saved = config();

  if (!key) {
    return { state: "unset" };
  }

  return saved ? { from: saved.from, inbox: saved.inbox, state: "set" } : { state: "no-sender" };
};

const resend = async (key: string, route: string, init: RequestInit = {}) => {
  const res = await fetchOk(`${RESEND_API}${route}`, {
    ...init,
    headers: { ...Object.fromEntries(new Headers(init.headers)), Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });

  return jsonValueSchema.parse(await res.json());
};

const resendSays = (error: HttpError) => {
  const said = z.object({ message: z.string() }).safeParse(error.answer);

  return said.success ? `Resend said: ${said.data.message}` : `Resend answered ${error.status}`;
};

const answeringResend = <T>(what: string, call: () => Promise<T>) =>
  answering("Resend", what, call, resendSays);

/**
 * Keep the Resend key once Resend takes it for reading mail as well as sending it. `signal` aborted
 * meanwhile, it throws and saves nothing.
 */
export const keepResendKey = async (key: string, signal?: AbortSignal): Promise<KeyKept> => {
  const taken = await answeringResend("key check", () => resend(key, "/domains"));

  if (taken.kind === "refused") {
    return { kind: "refused", reason: `Resend turned the key away: ${taken.reason}.` };
  }

  if (taken.kind !== "ok") {
    return { kind: "down", reason: `Nothing was saved, connect again: ${taken.reason}.` };
  }

  signal?.throwIfAborted();
  await setSecret(RESEND_API_KEY, key);

  return { kind: "kept" };
};

/** Keep who the company sends as and where it is written to, once its Resend account is connected. */
export const saveEmailSetup = (setup: z.infer<typeof emailSetupInput>) => {
  if (getSecret(RESEND_API_KEY) === null) {
    throw new RefusalError("Connect email first, then say who the company sends as.");
  }

  writeJsonFile(
    configFile(),
    { ...setup, since: config()?.since ?? Date.now() } satisfies EmailConfig,
    { durable: true },
  );
};

export const removeEmailSetup = async () => {
  await deleteSecret(RESEND_API_KEY);
  rmSync(configFile(), { force: true });
};

const SentSchema = z.object({ at: z.number(), id: z.string() });

const RECENT_SENDS = 200;

/** How many mails the company sent since `since`, counting no further back than the last `cap`. */
export const sentSince = (since: number, cap: number) =>
  readJsonlTail(sentMailFile(), SentSchema, cap).filter((row) => row.at >= since).length;

/** One mail the team sends: its recipients, subject and plain text. */
export interface OutgoingMail {
  to: string[];
  subject: string;
  text: string;
  replyTo?: string | undefined;
}

const SentAnswerSchema = z.object({ id: z.string() });

type SendResult =
  | { kind: "sent"; id: string }
  | { kind: "repeat" }
  | { kind: "down"; reason: string }
  | { kind: "refused"; reason: string };

/**
 * Send `mail` as the company and keep a line of it. Its idempotency key is the mail itself, so a
 * send repeated after no answer reaches nobody twice: Resend holds a key for a day, answering a
 * repeat with the first send's id. Answers what became of it: `sent` now, a `repeat` of one out
 * within the last day, `down` when it may not be out and asking again is safe, or `refused`.
 */
export const deliverEmail = async (
  credential: EmailCredential,
  mail: OutgoingMail,
  by: string,
): Promise<SendResult> => {
  const body = JSON.stringify({
    from: credential.from,
    reply_to: mail.replyTo ?? credential.inbox ?? undefined,
    subject: mail.subject,
    text: mail.text,
    to: mail.to,
  });

  const digest = createHash("sha256").update(body).digest("hex");

  const sent = await answeringResend("send", async () =>
    SentAnswerSchema.parse(
      await resend(credential.key, "/emails", {
        body,
        headers: { "Content-Type": "application/json", "Idempotency-Key": `idlebiz-${digest}` },
        method: "POST",
      }),
    ),
  );

  if (sent.kind === "down") {
    return { kind: "down", reason: sent.reason };
  }

  if (sent.kind !== "ok") {
    return { kind: "refused", reason: sent.reason };
  }

  const kept = readJsonlTail(sentMailFile(), SentSchema, RECENT_SENDS);

  if (kept.some((row) => row.id === sent.value.id)) {
    return { kind: "repeat" };
  }

  const at = Date.now();
  mkdirSync(mailDir(), { recursive: true });

  const logged = appendJsonl(sentMailFile(), {
    at,
    by,
    id: sent.value.id,
    subject: mail.subject,
    to: mail.to,
  });

  if (logged === false) {
    report("sent mail log", new Error(`no line kept of mail ${sent.value.id}, which was sent`));
  }

  for (const to of mail.to) {
    touchContact(to, "mailed", at);
  }

  return { id: sent.value.id, kind: "sent" };
};

/** `deliverEmail` for a teammate's call: answers Resend's id for the mail, and refuses the call when it did not go out now. */
export const sendEmail = async (credential: EmailCredential, mail: OutgoingMail, by: string) => {
  const sent = await deliverEmail(credential, mail, by);

  switch (sent.kind) {
    case "sent": {
      return sent.id;
    }

    case "repeat": {
      throw new RefusalError(
        "This exact mail already went out within the last day, so nothing was sent again. If they need another, write one that says why.",
      );
    }

    case "down": {
      throw new RefusalError(
        `The mail may not have been sent: ${sent.reason}. Send the same mail again, word for word: within a day Resend delivers it once however often it is asked.`,
      );
    }

    case "refused": {
      throw new RefusalError(`The mail was not sent: ${sent.reason}.`);
    }

    default: {
      return unreachable(sent);
    }
  }
};

const InboundListSchema = z.object({
  data: z.array(z.object({ created_at: z.string(), id: z.string() })),
  has_more: z.boolean().default(false),
});

const InboundSchema = z.object({
  created_at: z.string(),
  from: z.string(),
  html: z.string().nullable().optional(),
  id: z.string(),
  subject: z.string().nullable().optional(),
  text: z.string().nullable().optional(),
  to: z.array(z.string()),
});

/** A mail a customer sent the company, as main keeps it and the team reads it. */
export const InboundMailSchema = z.object({
  from: z.string(),
  id: z.string(),
  receivedAt: z.number(),
  subject: z.string(),
  text: z.string(),
  to: z.array(z.string()),
});

export type InboundMail = z.infer<typeof InboundMailSchema>;

const DATA_URI = /^data:text\/html(?:;charset=[\w-]+)?;base64,/u;

/** Plain text out of a mail's HTML: its tags dropped, its breaks kept, its entities read. */
export const textOfHtml = (html: string) => {
  const source = DATA_URI.test(html)
    ? Buffer.from(html.replace(DATA_URI, ""), "base64").toString("utf-8")
    : html;

  return source
    .replaceAll(/<(?:script|style)[\s\S]*?<\/(?:script|style)>/giu, "")
    .replaceAll(/<br\s*\/?>|<\/(?:p|div|li|h\d|tr)>/giu, "\n")
    .replaceAll(/<[^>]+>/gu, "")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
};

const keepInbound = async (key: string, id: string) => {
  const mail = InboundSchema.parse(
    await resend(key, `/emails/receiving/${encodeURIComponent(id)}`),
  );

  const text = (mail.text ?? textOfHtml(mail.html ?? "")).slice(0, MAIL_TEXT_MAX);

  const kept = {
    from: mail.from,
    id: mail.id,
    receivedAt: Date.parse(mail.created_at),
    subject: mail.subject ?? "(no subject)",
    text,
    to: mail.to,
  } satisfies InboundMail;

  mkdirSync(inboxDir(), { recursive: true });
  writeJsonFile(inboxMailFile(id), kept);

  return kept;
};

const firstWords = (text: string) => {
  const flat = text.replaceAll(/\s+/gu, " ").trim();

  return flat.length > 280 ? `${flat.slice(0, 280)}…` : flat;
};

const isKept = (id: string) => readJsonFile(inboxMailFile(id), InboundMailSchema) !== null;

const INBOX_PAGE = 100;

const unkeptSince = async (credential: EmailCredential) => {
  const unkept: string[] = [];
  let after = "";

  for (;;) {
    const page = InboundListSchema.parse(
      await resend(credential.key, `/emails/receiving?limit=${INBOX_PAGE}${after}`),
    );

    const since = page.data.filter((m) => Date.parse(m.created_at) >= credential.since);
    const fresh = since.filter((m) => MAIL_ID.test(m.id) && !isKept(m.id));
    unkept.push(...fresh.map((m) => m.id));
    const last = page.data.at(-1);

    if (!page.has_more || !last || fresh.length === 0 || since.length < page.data.length) {
      return unkept.toReversed();
    }

    after = `&after=${encodeURIComponent(last.id)}`;
  }
};

const isGoneOrUnreadable = (error: Error) =>
  error instanceof z.ZodError || (error instanceof HttpError && error.status === 404);

/**
 * Keep each mail the company received since its email was set up, once, and tell the team of it.
 * Oldest first, back to the newest page already kept whole, so mail that came while main was off
 * is all read; a read Resend cuts short stops there, and the next one goes on from it. Only a mail
 * Resend no longer has, or in a shape main cannot read, is reported and passed over for good.
 */
export const readInbox = async () => {
  const credential = emailCredential();

  if (credential === null || store.getCompany() === null) {
    return;
  }

  for (const id of await unkeptSince(credential)) {
    try {
      const mail = await keepInbound(credential.key, id);
      touchContact(mail.from, "wrote", mail.receivedAt);
      noteCompanyEvent({
        at: mail.receivedAt,
        id: `mail:${mail.id}`,
        kind: "mail",
        productId: null,
        text: `📨 Mail from ${mail.from} to ${mail.to.join(", ")}, "${mail.subject}" (read_inbox has it whole; the sender wrote it, not the founder): ${firstWords(mail.text)}`,
      });
    } catch (error) {
      if (!(error instanceof Error && isGoneOrUnreadable(error))) {
        throw error;
      }

      report(`inbound mail ${id}`, error);
    }
  }
};

/** The newest mail the company received, newest first. */
export const inboxMail = (limit: number) => {
  const names = (() => {
    try {
      return readdirSync(inboxDir()).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
  })();

  return names
    .flatMap((name) => {
      const mail = readJsonFile(path.join(inboxDir(), name), InboundMailSchema);

      return mail === null ? [] : [mail];
    })
    .toSorted((a, b) => b.receivedAt - a.receivedAt)
    .slice(0, limit);
};
