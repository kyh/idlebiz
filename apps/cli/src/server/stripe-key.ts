import { getJson } from "./lib/http.ts";
import type { VendorFault } from "./lib/vendor-call.ts";
import { STRIPE_SECRET_KEY } from "./vault/names.ts";
import { deleteSecret, getSecret, setSecret } from "./vault/vault.ts";
import { STRIPE_API, answeringStripe, isTestKey, stripeHeaders } from "./stripe-api.ts";
import type { StripeKeyStatus } from "@repo/domain/integrations";
import { forgetStripeRead } from "./metrics.ts";
import type { StripeAnswer } from "./metrics.ts";
import { RefusalError } from "./refusal.ts";

const SERVER_KEY = /^[rs]k_(?:live|test)_[0-9A-Za-z]+$/u;

const PROBE = `${STRIPE_API}/v1/payment_links?limit=1`;

let refusedKey: string | null = null;

/** What the metrics pulse's read of `key` says of it; a refusal shows without deleting the key. */
export const noteStripeRead = (key: string, answer: StripeAnswer) => {
  if (answer === "refused") {
    refusedKey = key;
  } else if (answer === "accepted") {
    refusedKey = null;
  }
};

export const stripeKeyStatus = () => {
  const key = getSecret(STRIPE_SECRET_KEY);

  if (!key) {
    return { state: "unset" } satisfies StripeKeyStatus;
  }

  const last4 = key.slice(-4);
  const livemode = !isTestKey(key);

  return (
    key === refusedKey ? { last4, livemode, state: "refused" } : { last4, livemode, state: "set" }
  ) satisfies StripeKeyStatus;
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

  const probed = await answeringStripe("key check", () => getJson(PROBE, stripeHeaders(key)));

  if (probed.kind !== "ok") {
    throw new RefusalError(turnedAway(probed));
  }

  await setSecret(STRIPE_SECRET_KEY, key);
  refusedKey = null;
  forgetStripeRead();
};

export const removeStripeKey = async () => {
  await deleteSecret(STRIPE_SECRET_KEY);
};
