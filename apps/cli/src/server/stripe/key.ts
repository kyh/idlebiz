import { unreachable } from "@repo/domain/errors";
import type { KeyKept } from "../lib/vendor-call.ts";
import { STRIPE_SECRET_KEY } from "../vault/names.ts";
import { deleteSecret, getSecret, setSecret } from "../vault/vault.ts";
import { answeringStripe, isTestKey, stripeGet, stripePost } from "./api.ts";
import type { StripeKeyStatus } from "@repo/domain/integrations";
import { forgetStripeRead } from "../company/metrics.ts";
import type { StripeAnswer } from "../company/metrics.ts";

const PROBE = "/v1/payment_links?limit=1";

let short: { key: string; state: "refused" | "no-invoices" } | null = null;

/** What the metrics pulse's read of `key` says of it; what it can't read shows without deleting the key. */
export const noteStripeRead = (key: string, answer: StripeAnswer) => {
  switch (answer) {
    case "refused":
    case "no-invoices": {
      short = { key, state: answer };
      break;
    }

    case "accepted": {
      short = null;
      break;
    }

    case "invoices-unanswered": {
      short = short?.state === "refused" ? null : short;
      break;
    }

    case "unanswered": {
      break;
    }

    default: {
      unreachable(answer);
    }
  }
};

export const stripeKeyStatus = (): StripeKeyStatus => {
  const key = getSecret(STRIPE_SECRET_KEY);

  if (!key) {
    return { state: "unset" };
  }

  const last4 = key.slice(-4);
  const livemode = !isTestKey(key);

  return { last4, livemode, state: short?.key === key ? short.state : "set" };
};

const NEEDED_WRITES = {
  "Payment Links": "/v1/payment_links",
  Prices: "/v1/prices",
  Products: "/v1/products",
} as const;

const writesOf = async (key: string) =>
  await Promise.all(
    Object.entries(NEEDED_WRITES).map(async ([name, path]) => ({
      answer: await answeringStripe("key check", () => stripePost(key, path, {})),
      name,
    })),
  );

/**
 * Keep `key` once Stripe has taken it for reading and making payment links; else nothing is saved.
 * Each write it is tried on names nothing to make, so Stripe turns it down either way and makes none.
 * `signal` aborted meanwhile, it throws and saves nothing.
 */
export const keepStripeKey = async (key: string, signal?: AbortSignal): Promise<KeyKept> => {
  const probed = await answeringStripe("key check", () => stripeGet(key, PROBE));

  if (probed.kind === "refused") {
    return { kind: "refused", reason: `Stripe turned the key away: ${probed.reason}` };
  }

  if (probed.kind !== "ok") {
    return { kind: "down", reason: `Nothing was saved, connect again: ${probed.reason}` };
  }

  const writes = await writesOf(key);
  const lacking = writes.flatMap(({ answer, name }) => (answer.kind === "refused" ? [name] : []));

  if (lacking.length > 0) {
    return {
      kind: "down",
      reason: `The key Stripe made for IdleBiz can't make a payment link yet. In your Stripe Dashboard, under API keys, give it Write on ${lacking.join(", ")}, then connect again.`,
    };
  }

  for (const { answer } of writes) {
    if (answer.kind === "down") {
      return { kind: "down", reason: `Nothing was saved, connect again: ${answer.reason}` };
    }
  }

  signal?.throwIfAborted();
  await setSecret(STRIPE_SECRET_KEY, key);
  short = null;
  forgetStripeRead();

  return { kind: "kept" };
};

export const removeStripeKey = async () => {
  await deleteSecret(STRIPE_SECRET_KEY);
};
