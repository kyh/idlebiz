import { unreachable } from "@repo/domain/errors";
import type { Product } from "@repo/domain/domain";
import { formatCents } from "@repo/domain/format";
import { switchOffRetiredLinks } from "../stripe/retired-links.ts";
import { makingPaymentLink } from "../stripe/reset-links.ts";
import { linkVendor } from "../stripe/link-record.ts";
import type { BillingPeriod, ChargeLink, CompanyLink, LinkVendor } from "../stripe/link-record.ts";
import type { LinkOrder, Order, OrderSubscription } from "../orders/order.ts";
import { emailCredential } from "../mail/email.ts";
import { RefusalError } from "../refusal.ts";
import { STRIPE_SECRET_KEY } from "../vault/names.ts";
import { getSecret } from "../vault/vault.ts";
import * as store from "../store/store.ts";
import { isTestKey } from "../stripe/api.ts";
import { CHECKOUT_SESSION_PARAM, withCheckoutSession } from "../stripe/links.ts";
import type { StripeNeed } from "../stripe/links.ts";
import { TOOL_SPECS } from "../tool-specs.ts";
import type { ToolName } from "../tool-specs.ts";
import { define, needIntegration, productFor, requireSignOff } from "./define.ts";
import type { RunContext, Tool } from "./define.ts";
import { domainsLabel, productHosts, requireVercel } from "./vercel.ts";

/** Why money on `product` cannot be counted for `bet`, or null when it can. */
export const revenueBetRefusal = (bet: string, product: Product) => {
  const claimed = store.getBet(bet);

  return claimed?.productId === product.id &&
    claimed.claim.metric === "revenue" &&
    (claimed.state.kind === "open" || claimed.state.kind === "measuring")
    ? null
    : `"${bet}" is not a revenue bet on ${product.id} that is open or measuring — read_bets lists every live bet, what it counts and its product.`;
};

export const TEST_MODE =
  " Stripe is in test mode: the link takes no real money, and what it takes counts for nothing unless a developer's launch opts in to count test money.";

export const UNRECORDED_LINK =
  "Stripe may have made the payment link: it took the create but answered in a shape IdleBiz does not read, so IdleBiz recorded no link and would never switch one off. Ask the founder to look under Payment Links in their Stripe Dashboard and switch off any it made, rather than sign off again: for a day Stripe answers the same request the same way.";

const RESUMES_ON_LIVE_KEY =
  "this task resumes automatically once a live account is connected: a test-mode one counts no money, so it keeps waiting.";

const NO_STRIPE_KEY = `IdleBiz has no Stripe key to charge with: the founder has a Stripe card waiting that takes them to the Setup window to connect one. Continue with what you can — ${RESUMES_ON_LIVE_KEY}`;

/** The founder's Stripe key, or the call held on asking them for one, saying `reason`. */
export const requireStripeKey = (ctx: RunContext, reason: string) =>
  getSecret(STRIPE_SECRET_KEY) ??
  needIntegration(
    ctx,
    "stripe",
    reason,
    NO_STRIPE_KEY,
    "IdleBiz has no Stripe key to charge with.",
  );

const afterPaymentRefusal = (url: URL) => {
  if (url.protocol !== "https:") {
    return `${url.href} is not https: buyers who paid are sent only to an https page on the product's own domain.`;
  }

  if (url.username !== "" || url.password !== "") {
    return `${url.href} carries a login: the page buyers land on has to be public, since they arrive with none.`;
  }

  if (url.port !== "") {
    return `${url.href} names port ${url.port}: Vercel serves the product only on https's own port, so name the page without one.`;
  }

  if (url.searchParams.has(CHECKOUT_SESSION_PARAM)) {
    return `${url.href} already has a ${CHECKOUT_SESSION_PARAM}: IdleBiz adds it, filled with each buyer's checkout session, so name the page without it.`;
  }

  return null;
};

const MADE_UP_SESSION = "cs_live_idlebizcheck";

const requireOpenPage = async (ctx: RunContext, page: string) => {
  const opened = await ctx.openUnlockPage(withCheckoutSession(page, MADE_UP_SESSION), false);

  if (opened.kind === "broken") {
    throw new RefusalError(
      `${page} would not let a buyer in: opened with a made-up ${CHECKOUT_SESSION_PARAM}, ${opened.why}. Deploy it with the key its server asks Stripe with (see "Checking who paid"), have it answer a checkout it doesn't know with a page rather than a 404, then make the link.`,
    );
  }
};

const afterPaymentPage = async (ctx: RunContext, product: Product, page: string) => {
  const url = new URL(page);
  const refusal = afterPaymentRefusal(url);

  if (refusal !== null) {
    throw new RefusalError(refusal);
  }

  if (product.vercel === null) {
    throw new RefusalError(
      `${product.name} has no Vercel project yet: deploy the page buyers land on, which makes one, then make the link.`,
    );
  }

  const connection = requireVercel(ctx, `to check where ${product.name} sends buyers who paid`);
  const hosts = await productHosts(ctx, product, product.vercel, connection);

  if (!hosts.includes(url.hostname)) {
    throw new RefusalError(
      `${url.href} is not on ${product.name}'s production domains (${domainsLabel(hosts)}): buyers who paid are sent only to a page the product itself serves, where its server checks their checkout.`,
    );
  }

  await requireOpenPage(ctx, url.href);

  return url.href;
};

/** "$9.00", or "$9.00 every month". */
export const priceOf = (cents: number, every: BillingPeriod | null) =>
  every === null ? formatCents(cents) : `${formatCents(cents)} every ${every}`;

const chargeAction = (link: {
  name: string;
  price: string;
  product: string;
  bet: string | undefined;
  delivery: string | undefined;
  afterPayment: string | null;
}) =>
  [
    `payment link ${JSON.stringify(link.name)} at ${link.price} on ${link.product}`,
    link.bet === undefined ? "" : ` for bet ${link.bet}`,
    link.delivery === undefined ? "" : ` delivering ${JSON.stringify(link.delivery)}`,
    link.afterPayment === null ? "" : ` then send buyers to ${link.afterPayment}`,
    " and email each buyer how to get it",
  ].join("");

const afterSale = ({ afterPayment, delivery, id, subscription }: ChargeLink) => {
  const lands =
    afterPayment === undefined
      ? ""
      : ` Each buyer who pays lands on ${afterPayment} with a ${CHECKOUT_SESSION_PARAM} naming their checkout session: unlock only what the product's server reads there as paid on this link, ${id}. Deploy that id before you share the link, or every buyer is refused.`;

  const card =
    delivery === null
      ? ""
      : ` The founder gets a card for each paid checkout${subscription === undefined ? "" : " and each renewal"}, with the buyer's email and your delivery.`;

  const manage =
    subscription === undefined
      ? ""
      : ` Subscribers change their card or cancel at ${subscription.manageUrl}, signing in with their email: link it from the product, where a subscriber can find it.`;

  const mailed =
    emailCredential() === null
      ? " The company has no email yet, so no buyer is mailed their way back in: request_integration for email before you share the link."
      : " IdleBiz mails each buyer how to get what they bought.";

  return `${lands}${card}${manage}${mailed}`;
};

/** What a Stripe key must be granted for a tool, in the words the founder and the agent read. */
export interface StripeGrant {
  can: string;
  why: string;
  permissions: string;
}

const GRANTS = {
  checkout: {
    can: "read checkouts",
    permissions: "Read on Checkout Sessions",
    why: "which is how each buyer who paid is found and given what they bought",
  },
  link: {
    can: "make payment links",
    permissions: "Write on Payment Links, Prices and Products",
    why: "which charging through one needs",
  },
  listing: {
    can: "make shipping rates or read checkouts and charges",
    permissions: "Write on Shipping Rates, and Read on Checkout Sessions and Charges",
    why: "which selling a print needs",
  },
  subscription: {
    can: "sell subscriptions",
    permissions:
      "Write on Payment Links, Prices, Products, Subscriptions and Customer portal, and Read on Invoices and Checkout Sessions",
    why: "which charging a buyer again each period needs",
  },
} satisfies Record<StripeNeed, StripeGrant>;

/** Ask the founder to give `key`, which Stripe turned away, `grant`, saying `reason`, which ends the call. */
export const stripeTurnedAway = (
  ctx: RunContext,
  key: string,
  grant: StripeGrant,
  reason: string,
): never =>
  needIntegration(
    ctx,
    "stripe",
    `Stripe won't let IdleBiz's key ${grant.can}, ${grant.why} (${reason}): in your Stripe Dashboard, under API keys, give the key IdleBiz uses ${grant.permissions}, then connect Stripe again in the Setup window`,
    `Stripe won't let IdleBiz's key ${grant.can}: the founder has a Stripe card waiting to give it that. Continue with what you can — this task resumes automatically once they connect Stripe again.`,
    `Stripe won't let IdleBiz's key ${grant.can}.`,
    key,
  );

/** End the call unless Stripe says the founder's `key` reaches what `need` names. */
export const requireStripeAccess = async (ctx: RunContext, key: string, need: StripeNeed) => {
  const access = await ctx.stripeAccess(key, need);
  const grant = GRANTS[need];

  switch (access.kind) {
    case "granted": {
      return;
    }

    case "refused": {
      return stripeTurnedAway(ctx, key, grant, access.reason);
    }

    case "unreachable": {
      throw new RefusalError(
        `Stripe could not be asked whether IdleBiz's key can ${grant.can} (${access.reason}); try again.`,
      );
    }

    default: {
      return unreachable(access);
    }
  }
};

const RECENT_ORDERS = 20;

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

const subscriptionStanding = (
  { endsAt, handedOver, status }: OrderSubscription,
  vendor: LinkVendor,
) => {
  if (endsAt !== null) {
    return `subscription cancelled, ${endsAt > Date.now() ? "paid up until" : "ended"} ${dayOf(endsAt)}`;
  }

  return `subscription ${status}${handedOver ? `, for the founder to cancel in ${vendor}` : ""}`;
};

const mailStanding = ({ mail }: LinkOrder) => {
  switch (mail?.kind) {
    case "due": {
      return "not mailed how to get it yet";
    }

    case "sent": {
      return `mailed how to get it ${dayOf(mail.at)}`;
    }

    case "failed": {
      return `could not be mailed how to get it (${mail.why}); the founder has a card`;
    }

    case undefined: {
      return null;
    }

    default: {
      return unreachable(mail);
    }
  }
};

const linkOrderStanding = (order: LinkOrder) => {
  if (!order.livemode) {
    return "paid in test mode, so nobody paid and nothing is owed";
  }

  return [
    order.delivery === null
      ? "paid through a payment link"
      : `the founder delivers it: ${order.delivery}`,
    order.subscription === undefined ? null : subscriptionStanding(order.subscription, "Stripe"),
    mailStanding(order),
  ]
    .filter((bit) => bit !== null)
    .join("; ");
};

const orderStanding = (order: Order) => {
  if (order.kind === "unreadable") {
    return `not sent to Printful: ${order.why}; the founder handles it`;
  }

  if (order.kind === "link") {
    return linkOrderStanding(order);
  }

  if (order.kind === "whop") {
    if (!order.livemode) {
      return "paid in Whop's sandbox, so nobody paid";
    }

    return order.subscription === undefined
      ? "Whop gave them access and mailed them"
      : `Whop gave them access and mailed them; ${subscriptionStanding(order.subscription, "Whop")}`;
  }

  const { stage } = order;

  switch (stage.kind) {
    case "received": {
      return "paid, not at Printful yet";
    }

    case "pricing": {
      return `a draft at Printful (order ${stage.printfulId}), being priced`;
    }

    case "confirmed": {
      return `at Printful (order ${stage.printfulId}): ${order.printfulStatus ?? "submitted"}`;
    }

    case "held": {
      return `waiting on the founder: ${stage.why}`;
    }

    case "test": {
      return order.costCents === null
        ? `paid in test mode; Printful never priced draft ${stage.printfulId}, so it was deleted, never sent`
        : `paid in test mode, so only priced as Printful draft ${stage.printfulId}, never sent`;
    }

    default: {
      return unreachable(stage);
    }
  }
};

const linkStanding = (held: CompanyLink) => {
  const { state } = held.link;
  const vendor = linkVendor(held);

  switch (state.kind) {
    case "selling": {
      return store.isRetiredProduct(held.link.productId)
        ? `not switched off yet: IdleBiz switches it off at ${vendor} as soon as it can`
        : "selling";
    }

    case "retrying": {
      return `not switched off yet: ${vendor} did not answer (${state.why}), so IdleBiz asks again each pulse and hands it to the founder if ${vendor} keeps not answering`;
    }

    case "switched-off": {
      return state.by === "founder"
        ? `switched off by hand in ${vendor}'s dashboard ${dayOf(state.at)}, the founder says, so it takes no new money`
        : `switched off at ${vendor} ${dayOf(state.at)}, when its product retired, so it takes no new money`;
    }

    case "left-on": {
      return `still on at ${vendor}, which would not switch it off (${state.why}): the founder switches it off by hand`;
    }

    default: {
      return unreachable(state);
    }
  }
};

export const linkEntry = (held: CompanyLink) =>
  `${JSON.stringify(held.link.name)} ${held.link.url} is ${linkStanding(held)}`;

/**
 * What became of a link Stripe or Whop made while its product retired: switched off at once, as the
 * retirement's own were. Null while the product is live.
 */
export const madeWhileRetiring = async (product: Product, linkId: string) => {
  if (!store.isRetiredProduct(product.id)) {
    return null;
  }

  await switchOffRetiredLinks();
  const link = store.paymentLinks().find((l) => l.link.id === linkId);
  const standing = link === undefined ? "" : ` Its link ${linkEntry(link)}.`;

  return `${product.name} was retired while its payment link was being made.${standing} Each order already paid through it still ships.`;
};

const orderEntry = (order: Order) => {
  const listing =
    order.kind === "link" || order.kind === "whop"
      ? order.name
      : (store.getListing(order.listingId)?.name ?? order.listingId);

  const day = dayOf(order.createdAt);
  const lines = [`- ${day} · ${listing}`];

  if (order.kind === "sale") {
    const { recipient: to } = order;
    lines[0] += ` (${order.variant.label}) × ${order.quantity}`;

    const address = [
      to.address1,
      to.address2,
      to.city,
      `${to.stateCode} ${to.zip}`,
      to.countryCode,
    ];

    lines.push(
      `  ${[to.name, order.email, to.phone].filter(Boolean).join(", ")}`,
      `  ${address.filter(Boolean).join(", ")}`,
    );
  } else if (order.email !== null) {
    lines.push(`  ${order.email}`);
  }

  if (order.kind === "link" && order.access !== undefined) {
    lines.push(`  Their own way in, for them alone: ${order.access}`);
  }

  lines[0] += ` · paid ${formatCents(order.collectedCents)} · ${orderStanding(order)}`;

  return lines.join("\n");
};

const needsOf = (period: BillingPeriod | null): readonly StripeNeed[] =>
  period === null ? ["link", "checkout"] : ["link", "checkout", "subscription"];

/** The product a sale is made on, or the call refused: there is none, or `bet` cannot count its money. */
export const productToCharge = (
  ctx: RunContext,
  named: string | undefined,
  bet: string | undefined,
): Product => {
  const productId = productFor(ctx, named);

  if (productId === null) {
    throw new RefusalError("There is no product to charge for — create_product first.");
  }

  const product = store.getProduct(productId);

  if (!product) {
    throw new RefusalError(store.noSuchProduct(productId));
  }

  const notTheBet = bet === undefined ? null : revenueBetRefusal(bet, product);

  if (notTheBet !== null) {
    throw new RefusalError(notTheBet);
  }

  return product;
};

export const MONEY_TOOLS = {
  create_payment_link: define(
    TOOL_SPECS.create_payment_link,
    async (ctx, { afterPaymentUrl, amountUsd, bet, delivery, every, name, product: named }) => {
      if (afterPaymentUrl === undefined && delivery === undefined) {
        throw new RefusalError(
          "Nothing says how a buyer gets what they pay for, so they would get only Stripe's receipt. Name afterPaymentUrl, the product's page that unlocks or thanks them, or delivery, what the founder sends each one.",
        );
      }

      const product = productToCharge(ctx, named, bet);

      const afterPayment =
        afterPaymentUrl === undefined
          ? null
          : await afterPaymentPage(ctx, product, afterPaymentUrl);

      const cents = Math.round(amountUsd * 100);
      const period = every ?? null;
      const price = priceOf(cents, period);

      const key = requireStripeKey(
        ctx,
        `to sell ${JSON.stringify(name)} at ${price} through a payment link`,
      );

      for (const need of needsOf(period)) {
        await requireStripeAccess(ctx, key, need);
      }

      requireSignOff(
        ctx,
        chargeAction({ afterPayment, bet, delivery, name, price, product: product.id }),
        "payments",
      );
      const kept = makingPaymentLink();

      try {
        const made = await ctx.createPaymentLink({
          afterPayment,
          bet: bet ?? null,
          cents,
          delivery: delivery ?? null,
          every: period,
          key,
          name,
          product: product.id,
        });

        if (made.kind === "refused") {
          return stripeTurnedAway(
            ctx,
            key,
            GRANTS[period === null ? "link" : "subscription"],
            made.reason,
          );
        }

        if (made.kind === "failed") {
          throw new RefusalError(`Stripe made no payment link: ${made.reason}`);
        }

        if (made.kind === "unrecorded") {
          throw new RefusalError(UNRECORDED_LINK);
        }

        if (store.getChargeLink(made.id) !== null) {
          return `Stripe gave back the payment link it made for this same request within the last day, so no second one was made: ${made.url}`;
        }

        const link: ChargeLink = {
          betId: bet ?? null,
          cents,
          createdAt: Date.now(),
          delivery: delivery ?? null,
          id: made.id,
          livemode: !isTestKey(key),
          name,
          productId: product.id,
          state: { kind: "selling" },
          url: made.url,
        };

        if (afterPayment !== null) {
          link.afterPayment = afterPayment;
        }

        if (made.subscription !== null) {
          link.subscription = made.subscription;
        }

        store.recordChargeLink(link);
        const retired = await madeWhileRetiring(product, made.id);

        if (retired !== null) {
          throw new RefusalError(retired);
        }

        const testMode = isTestKey(key) ? TEST_MODE : "";

        return `Created a payment link for "${name}" at ${price} on ${product.name}: ${made.url}${afterSale(link)}${testMode}`;
      } finally {
        kept();
      }
    },
  ),
  read_orders: define(TOOL_SPECS.read_orders, (ctx, { product: named }) => {
    const productId = productFor(ctx, named);

    if (productId === null) {
      throw new RefusalError("There is no product yet — create_product first.");
    }

    const orders = store
      .listOrders()
      .filter((o) => o.productId === productId)
      .toSorted((a, b) => b.createdAt - a.createdAt);

    const made = orders.length > 0 || store.madeProduct(productId);
    const name = store.getProduct(productId)?.name ?? (made ? productId : null);

    if (name === null) {
      throw new RefusalError(store.noSuchProduct(productId));
    }

    const retired = store.isRetiredProduct(productId);

    const told = store
      .paymentLinks()
      .filter(
        ({ link }) => link.productId === productId && (retired || link.state.kind !== "selling"),
      );

    const links =
      told.length === 0
        ? ""
        : `\nIts payment links:\n${told.map((l) => `- ${linkEntry(l)}`).join("\n")}`;

    if (orders.length === 0) {
      return `${name} has no paid orders yet.${links}`;
    }

    const shown = orders.slice(0, RECENT_ORDERS);

    return `${name}'s paid orders, newest first (${shown.length} of ${orders.length}):\n${shown.map(orderEntry).join("\n")}${links}`;
  }),
} satisfies Partial<Record<ToolName, Tool>>;
