import { unreachable } from "@repo/domain/errors";
import type { VendorFault } from "../lib/vendor-call.ts";
import { STRIPE_SECRET_KEY } from "../vault/names.ts";
import { deleteSecret, getSecret, setSecret } from "../vault/vault.ts";
import { answeringStripe, isTestKey, stripeGet } from "./api.ts";
import type { StripeKeyStatus } from "@repo/domain/integrations";
import { forgetStripeRead } from "../company/metrics.ts";
import type { StripeAnswer } from "../company/metrics.ts";
import { RefusalError } from "../refusal.ts";

const SERVER_KEY = /^[rs]k_(?:live|test)_[0-9A-Za-z]+$/u;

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

const turnedAway = (fault: VendorFault) => {
  if (fault.kind !== "refused") {
    return `Stripe couldn't check this key (${fault.reason}) — nothing was saved; try again.`;
  }

  return fault.status === 401
    ? "Stripe doesn't recognise this key — copy it again from the API keys page of your Stripe Dashboard."
    : "Stripe won't let this key make payment links — give the restricted key Write on Payment Links, Prices, Products and Shipping Rates and Read on Charges and Checkout Sessions, or use your secret key.";
};

/** Keep `key` once Stripe has taken it; refused, nothing is saved. */
export const saveStripeKey = async (key: string) => {
  if (!SERVER_KEY.test(key)) {
    throw new RefusalError(
      "That isn't a secret key — paste one that starts sk_ or rk_ from the API keys page of your Stripe Dashboard, not the publishable pk_ one.",
    );
  }

  const probed = await answeringStripe("key check", () => stripeGet(key, PROBE));

  if (probed.kind !== "ok") {
    throw new RefusalError(turnedAway(probed));
  }

  await setSecret(STRIPE_SECRET_KEY, key);
  short = null;
  forgetStripeRead();
};

export const removeStripeKey = async () => {
  await deleteSecret(STRIPE_SECRET_KEY);
};
