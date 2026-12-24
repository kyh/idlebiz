import { unreachable } from "@repo/domain/errors";
import type { VendorAnswer } from "../lib/vendor-call.ts";
import { STRIPE_SECRET_KEY } from "../vault/names.ts";
import { getSecret, hasSecret } from "../vault/vault.ts";
import { inWhopSandbox } from "../../env.ts";
import { cancelWhopMembership, whopMembership, whopMemberships } from "../whop/sales.ts";
import { whopCredential, whopKeyWithheld } from "../whop/key.ts";
import { closeWhopOffer } from "../whop/offers.ts";
import { linkVendor } from "./link-record.ts";
import type { CompanyLink, LinkVendor } from "./link-record.ts";
import { switchOffPaymentLink } from "./links.ts";
import type { SwitchOffResult } from "./links.ts";
import { cancelAtPeriodEnd, readSubscription, readSubscriptions } from "./subscriptions.ts";
import type { SubscriptionStanding } from "./subscriptions.ts";

/**
 * Whether what `vendor` sold waits for another launch: the key is kept but not readable in this
 * one, or this one talks to Whop's sandbox about a live sale, or the other way round.
 */
export const outOfReach = (vendor: LinkVendor, livemode: boolean) =>
  vendor === "Whop"
    ? whopKeyWithheld() || livemode === inWhopSandbox()
    : getSecret(STRIPE_SECRET_KEY) === null && hasSecret(STRIPE_SECRET_KEY);

const noKeyFor = (vendor: LinkVendor) => `IdleBiz has no ${vendor} key it can use`;

const closedAt = (answer: VendorAnswer<boolean>): SwitchOffResult => {
  switch (answer.kind) {
    case "ok": {
      return answer.value
        ? { kind: "off" }
        : { kind: "refused", reason: "Whop still lists it for sale" };
    }

    case "down": {
      return { kind: "unanswered", reason: answer.reason };
    }

    case "refused":
    case "missing":
    case "rejected": {
      return { kind: "refused", reason: answer.reason };
    }

    default: {
      return unreachable(answer);
    }
  }
};

const keyFor = (vendor: LinkVendor) =>
  vendor === "Whop" ? (whopCredential()?.key ?? null) : getSecret(STRIPE_SECRET_KEY);

/** Stop `held` taking money, with the founder's key for whoever takes it. */
export const switchOffLink = async (held: CompanyLink): Promise<SwitchOffResult> => {
  const key = keyFor(linkVendor(held));

  if (key === null) {
    return { kind: "refused", reason: noKeyFor(linkVendor(held)) };
  }

  return held.kind === "whop"
    ? closedAt(await closeWhopOffer(key, held.link.id))
    : await switchOffPaymentLink(key, held.link.id);
};

/** Where the founder switches `held` off by hand. */
export const switchOffByHand = (held: CompanyLink) =>
  held.kind === "whop"
    ? `In Whop's dashboard, open Products, find ${JSON.stringify(held.link.name)} (${held.link.whopProductId}) and archive its price ${held.link.id}`
    : `In Stripe's dashboard, open Payment links, find ${held.link.id} and deactivate it`;

/** Every subscription sold on `held`, ended ones included, or null when it charges once. */
export const subscriptionsOn = async (
  held: CompanyLink,
): Promise<VendorAnswer<SubscriptionStanding[]> | null> => {
  if (held.kind === "whop") {
    const credential = whopCredential();

    if (held.link.every === null) {
      return null;
    }

    return credential === null
      ? { kind: "rejected", reason: noKeyFor("Whop") }
      : await whopMemberships(credential, held.link.whopProductId);
  }

  const subscription = held.kind === "charge" ? held.link.subscription : undefined;

  if (subscription === undefined) {
    return null;
  }

  const key = keyFor("Stripe");

  return key === null
    ? { kind: "rejected", reason: noKeyFor("Stripe") }
    : await readSubscriptions(key, subscription.priceId);
};

/** Where the subscription `id` at `vendor` stands. */
export const subscriptionAt = async (
  vendor: LinkVendor,
  id: string,
): Promise<VendorAnswer<SubscriptionStanding>> => {
  const key = keyFor(vendor);

  if (key === null) {
    return { kind: "rejected", reason: noKeyFor(vendor) };
  }

  return vendor === "Whop" ? await whopMembership(key, id) : await readSubscription(key, id);
};

/** Stop the subscription `id` at `vendor` renewing, once the period its buyer paid for ends. */
export const stopRenewing = async (
  vendor: LinkVendor,
  id: string,
): Promise<VendorAnswer<SubscriptionStanding>> => {
  const key = keyFor(vendor);

  if (key === null) {
    return { kind: "rejected", reason: noKeyFor(vendor) };
  }

  return vendor === "Whop" ? await cancelWhopMembership(key, id) : await cancelAtPeriodEnd(key, id);
};
