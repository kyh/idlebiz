import { mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { emailSetupInput } from "@repo/contract/email-contract";
import type { EmailStatus } from "@repo/domain/integrations";
import { jsonValueSchema } from "@repo/domain/json";
import { noteCompanyEvent } from "../company/events.ts";
import { touchContact } from "./contacts.ts";
import { appendJsonl, readJsonFile, readJsonlTail, writeJsonFile } from "../lib/fs.ts";
import { HttpError, fetchOk } from "../lib/http.ts";
import { report } from "../lib/report.ts";
import { inboxDir, inboxMailFile, mailDir, rootDir, sentMailFile } from "../paths.ts";
import { RefusalError } from "../refusal.ts";
import * as store from "../store/store.ts";
import { RESEND_API_KEY } from "../vault/names.ts";
import { deleteSecret, getSecret, setSecret } from "../vault/vault.ts";

const RESEND_API = "https://api.resend.com";
const CALL_TIMEOUT_MS = 15_000;
const RESEND_KEY = /^re_[\w-]{8,200}$/u;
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

export const emailStatus = () => {
  const credential = emailCredential();

  return (
    credential
      ? {
          from: credential.from,
          inbox: credential.inbox,
          last4: credential.key.slice(-4),
          state: "set",
        }
      : { state: "unset" }
  ) satisfies EmailStatus;
};

const resend = async (key: string, route: string, init: RequestInit = {}) => {
  const res = await fetchOk(`${RESEND_API}${route}`, {
    ...init,
    headers: { ...Object.fromEntries(new Headers(init.headers)), Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });

  return jsonValueSchema.parse(await res.json());
};

const UNREACHABLE = "Resend could not be reached";

const resendSays = (error: HttpError) => {
  const said = z.object({ message: z.string() }).safeParse(error.answer);

  return said.success ? `Resend said: ${said.data.message}` : `Resend answered ${error.status}`;
};

/** Keep the founder's Resend key once Resend takes it, with who the company sends as and where it is written to. */
export const saveEmailSetup = async (setup: z.infer<typeof emailSetupInput>) => {
  if (!RESEND_KEY.test(setup.key)) {
    throw new RefusalError(
      "That isn't a Resend API key: create one with full access at resend.com/api-keys and paste it whole (it starts re_).",
    );
  }

  try {
    await resend(setup.key, "/domains");
  } catch (error) {
    throw new RefusalError(
      error instanceof HttpError && error.refused
        ? "Resend doesn't take this key for reading mail: create one with Full access, not Sending access, and paste it."
        : `${error instanceof HttpError ? resendSays(error) : UNREACHABLE} — nothing was saved; try again.`,
    );
  }

  await setSecret(RESEND_API_KEY, setup.key);
  writeJsonFile(
    configFile(),
    {
      from: setup.from,
      inbox: setup.inbox,
      since: config()?.since ?? Date.now(),
    } satisfies EmailConfig,
    { durable: true },
  );
};

export const removeEmailSetup = async () => {
  await deleteSecret(RESEND_API_KEY);
  rmSync(configFile(), { force: true });
};

const SentSchema = z.object({ at: z.number() });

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

/** Send `mail` as the company and keep a line of it; answers Resend's id for it. */
export const sendEmail = async (credential: EmailCredential, mail: OutgoingMail, by: string) => {
  const answer = await (async () => {
    try {
      return await resend(credential.key, "/emails", {
        body: JSON.stringify({
          from: credential.from,
          reply_to: mail.replyTo ?? credential.inbox ?? undefined,
          subject: mail.subject,
          text: mail.text,
          to: mail.to,
        }),
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        method: "POST",
      });
    } catch (error) {
      throw new RefusalError(
        `The mail was not sent: ${error instanceof HttpError ? resendSays(error) : UNREACHABLE}.`,
        { cause: error },
      );
    }
  })();

  const sent = z.object({ id: z.string() }).safeParse(answer);

  if (!sent.success) {
    throw new Error("Resend answered a send with no id");
  }

  const at = Date.now();
  mkdirSync(mailDir(), { recursive: true });
  appendJsonl(sentMailFile(), { at, by, id: sent.data.id, subject: mail.subject, to: mail.to });

  for (const to of mail.to) {
    touchContact(to, "mailed", at);
  }

  return sent.data.id;
};

const InboundListSchema = z.object({
  data: z.array(z.object({ created_at: z.string(), id: z.string() })),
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

/** Keep each mail the company received since its email was set up, once, and tell the team of it. */
export const readInbox = async () => {
  const credential = emailCredential();

  if (credential === null || store.getCompany() === null) {
    return;
  }

  const listed = InboundListSchema.parse(
    await resend(credential.key, "/emails/receiving?limit=50"),
  );

  const fresh = listed.data
    .filter((m) => MAIL_ID.test(m.id) && Date.parse(m.created_at) >= credential.since)
    .filter((m) => readJsonFile(inboxMailFile(m.id), InboundMailSchema) === null)
    .toReversed();

  for (const { id } of fresh) {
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
