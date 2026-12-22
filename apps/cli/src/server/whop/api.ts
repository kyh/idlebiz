import { randomUUID } from "node:crypto";
import { z } from "zod";
import { parseJson } from "@repo/domain/json";
import type { JsonValue } from "@repo/domain/json";
import { HttpError, fetchOk } from "../lib/http.ts";
import { answering } from "../lib/vendor-call.ts";

const WHOP_API = "https://api.whop.com/api/v1";
const WHOP_SANDBOX_API = "https://sandbox-api.whop.com/api/v1";

const WHOP_VERSION = "2026-12-19";

const TIMEOUT_MS = 20_000;
const MAX_SENDS = 3;

/** The founder's Whop key and the Whop account it sells as. */
export interface WhopCredential {
  key: string;
  accountId: string;
}

/**
 * Whether this launch talks to Whop's sandbox, where no money moves. Whop's keys look the same in
 * both, so a developer's launch names it; an offer made there is never live.
 */
export const inWhopSandbox = () => process.env.IDLEBIZ_WHOP_SANDBOX === "1";

const callWhop = async (
  key: string,
  path: string,
  init: RequestInit,
  headers: Readonly<Record<string, string>> = {},
) => {
  const res = await fetchOk(`${inWhopSandbox() ? WHOP_SANDBOX_API : WHOP_API}${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      "Api-Version-Date": WHOP_VERSION,
      Authorization: `Bearer ${key}`,
      ...headers,
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const text = await res.text();

  return text === "" ? null : parseJson(text);
};

/** Read Whop's `path`, its query included, with `key`; throws HttpError on any non-2xx status. */
export const whopGet = (key: string, path: string) => callWhop(key, path, {});

const JSON_BODY = { "Content-Type": "application/json" };

const SENT_AGAIN = new Set([409, 500, 502, 503, 504]);

const sending = async (send: () => Promise<JsonValue>, sent = 1): Promise<JsonValue> => {
  try {
    return await send();
  } catch (error) {
    const answered = error instanceof HttpError && !SENT_AGAIN.has(error.status);

    if (sent >= MAX_SENDS || answered) {
      throw error;
    }

    return await sending(send, sent + 1);
  }
};

/**
 * Post `body` to Whop's `path` with `key`. A send that got no answer, or a 409, which says the
 * first is still under way, is sent again under the same idempotency key, so what it made is
 * answered rather than made twice; throws HttpError on any other non-2xx status.
 */
export const whopPost = (key: string, path: string, body: JsonValue) => {
  const headers = { ...JSON_BODY, "Idempotency-Key": `idlebiz-${randomUUID()}` };

  return sending(() =>
    callWhop(key, path, { body: JSON.stringify(body), method: "POST" }, headers),
  );
};

/** Change what Whop's `path` names, sent again as `whopPost` is: a second send changes nothing more. */
export const whopPatch = (key: string, path: string, body: JsonValue) =>
  sending(() => callWhop(key, path, { body: JSON.stringify(body), method: "PATCH" }, JSON_BODY));

export const whopDelete = (key: string, path: string) => callWhop(key, path, { method: "DELETE" });

const PAGE_SIZE = 100;
const MAX_PAGES = 100;

const PageSchema = z.object({
  data: z.array(z.unknown()),
  page_info: z.object({ end_cursor: z.string().nullish(), has_next_page: z.boolean() }),
});

/** Every row Whop lists at `path`, which carries a query already. Throws as `whopGet` does. */
export const everyWhopRow = async <T>(key: string, path: string, row: z.ZodType<T>) => {
  const rows: T[] = [];
  let after = "";

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { data, page_info: info } = PageSchema.parse(
      await whopGet(key, `${path}&first=${PAGE_SIZE}${after}`),
    );

    rows.push(...data.map((each) => row.parse(each)));

    if (!info.has_next_page || !info.end_cursor) {
      return rows;
    }

    after = `&after=${encodeURIComponent(info.end_cursor)}`;
  }

  throw new Error(`Whop lists more than ${MAX_PAGES * PAGE_SIZE} at ${path}`);
};

const Refusal = z.object({ error: z.object({ message: z.string() }) });

const whopSays = (error: HttpError) => {
  const said = Refusal.safeParse(error.answer);

  return said.success ? said.data.error.message : error.message;
};

export const answeringWhop = <T>(what: string, call: () => Promise<T>) =>
  answering("Whop", what, call, whopSays);
