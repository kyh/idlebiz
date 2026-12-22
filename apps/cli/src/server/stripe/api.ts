import { createHash } from "node:crypto";
import { z } from "zod";
import { jsonValueSchema } from "@repo/domain/json";
import type { JsonValue } from "@repo/domain/json";
import { fetchOk } from "../lib/http.ts";
import type { HttpError } from "../lib/http.ts";
import { answering } from "../lib/vendor-call.ts";

const STRIPE_API = "https://api.stripe.com";

const STRIPE_VERSION = "2025-03-31.basil";

const TIMEOUT_MS = 8000;

const headersOf = (key: string, idempotencyKey: string | undefined) => {
  const headers = new Headers({
    Authorization: `Bearer ${key}`,
    "Stripe-Version": STRIPE_VERSION,
  });

  if (idempotencyKey !== undefined) {
    headers.set("Idempotency-Key", idempotencyKey);
  }

  return headers;
};

/** Read Stripe's `path`, its query included, with `key`; throws HttpError on any non-2xx status. */
export const stripeGet = async (key: string, path: string) => {
  const res = await fetchOk(`${STRIPE_API}${path}`, {
    headers: headersOf(key, undefined),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  return jsonValueSchema.parse(await res.json());
};

/**
 * Post `form` to Stripe's `path` with `key`, answering with the headers too, since a replayed
 * idempotent call says so only there; throws HttpError on any non-2xx status.
 */
export const stripePost = async (
  key: string,
  path: string,
  form: Readonly<Record<string, string>>,
  idempotencyKey?: string,
): Promise<{
  body: JsonValue;
  headers: Headers;
}> => {
  const res = await fetchOk(`${STRIPE_API}${path}`, {
    body: new URLSearchParams(form),
    headers: headersOf(key, idempotencyKey),
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  return { body: jsonValueSchema.parse(await res.json()), headers: res.headers };
};

const Refusal = z.object({ error: z.object({ message: z.string() }) });

const stripeSays = (error: HttpError) => {
  const said = Refusal.safeParse(error.answer);

  return said.success ? said.data.error.message : error.message;
};

export const answeringStripe = <T>(what: string, call: () => Promise<T> | T) =>
  answering("Stripe", what, call, stripeSays);

export const isTestKey = (key: string) => /^[rs]k_test_/u.test(key);

/** The name a key's saved places in Stripe's lists are kept under: its mode and its hash, never the key. */
export const readerOf = (key: string) =>
  `${isTestKey(key) ? "test" : "live"}:${createHash("sha256").update(key).digest("hex").slice(0, 16)}`;

/**
 * Whether `text` carries a Stripe secret key, which does anything in the account it belongs to:
 * no product or teammate ever holds one, only a restricted key granted what it needs.
 */
export const holdsStripeSecretKey = (text: string) =>
  /\bsk_(?:live|test)_[0-9A-Za-z]{8,}/u.test(text);

/** Whether `text` carries any Stripe API key, secret or restricted. */
export const holdsStripeKey = (text: string) => /\b[rs]k_(?:live|test)_[0-9A-Za-z]{8,}/u.test(text);
