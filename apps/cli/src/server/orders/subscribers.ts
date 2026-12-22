import { unreachable } from "@repo/domain/errors";
import { formatCents } from "@repo/domain/format";
import { postToRoom } from "../company/room.ts";
import { report } from "../lib/report.ts";
import * as store from "../store/store.ts";
import { isTestKey } from "../stripe/api.ts";
import { readSubscription, subscriptionInvoices } from "../stripe/subscriptions.ts";
import type { PaidInvoice, SubscriptionStanding } from "../stripe/subscriptions.ts";
import { linkVendor } from "../stripe/link-record.ts";
import type { CompanyLink, LinkVendor } from "../stripe/link-record.ts";
import { keyWithheld, stopRenewing, subscriptionsOn } from "../stripe/switch-off.ts";
import { inWhopSandbox } from "../whop/api.ts";
import { whopCredential } from "../whop/key.ts";
import { STRIPE_SECRET_KEY } from "../vault/names.ts";
import { getSecret } from "../vault/vault.ts";
import { orderVendor, raiseDelivery, raiseOrderCard } from "./card.ts";
import { orderIdOf, renews, runsAt } from "./order.ts";
import type { LinkOrder, OrderSubscription, WhopOrder } from "./order.ts";

type Subscriber = (LinkOrder | WhopOrder) & { subscription: OrderSubscription };

const subscribers = (): Subscriber[] =>
  store
    .listOrders()
    .filter(
      (order): order is Subscriber =>
        (order.kind === "link" || order.kind === "whop") && order.subscription !== undefined,
    );

const reads = ({ kind, link }: CompanyLink) => {
  if (kind === "whop") {
    return whopCredential() !== null && link.livemode !== inWhopSandbox();
  }

  const key = getSecret(STRIPE_SECRET_KEY);

  return key !== null && link.livemode !== isTestKey(key);
};

const subscriberOf = (id: string) =>
  subscribers().find(({ subscription }) => subscription.id === id);

/** How many subscribers a product still owes, or `unread`, `why` in words the lead can act on. */
export type OwedSubscribers = { kind: "read"; count: number } | { kind: "unread"; why: string };

const sellsSubscription = (held: CompanyLink) =>
  (held.kind === "charge" && held.link.subscription !== undefined) ||
  (held.kind === "whop" && held.link.every !== null);

/**
 * Count the live subscribers `productId` still owes at `now`, those who cancelled with paid time
 * left included. Asks Stripe and Whop themselves, since one who bought in the last half hour is on
 * no order yet.
 */
export const owedSubscribers = async (productId: string, now: number): Promise<OwedSubscribers> => {
  const standings = new Map<string, Pick<OrderSubscription, "endsAt" | "status">>(
    subscribers()
      .filter((order) => order.productId === productId && order.livemode)
      .map(({ subscription }) => [subscription.id, subscription]),
  );

  for (const held of store.paymentLinks()) {
    if (held.link.productId !== productId || !held.link.livemode || !sellsSubscription(held)) {
      continue;
    }

    if (!reads(held)) {
      return {
        kind: "unread",
        why: `IdleBiz has no live ${linkVendor(held)} key to ask with`,
      };
    }

    const read = await subscriptionsOn(held);

    if (read === null) {
      continue;
    }

    if (read.kind !== "ok") {
      return { kind: "unread", why: read.reason };
    }

    for (const standing of read.value) {
      standings.set(standing.id, standing);
    }
  }

  return {
    count: [...standings.values()].filter((standing) => runsAt(standing, now)).length,
    kind: "read",
  };
};

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

const noteStanding = (order: Subscriber, { endsAt, status }: SubscriptionStanding): Subscriber => {
  const { subscription } = order;

  if (subscription.endsAt === endsAt && subscription.status === status) {
    return order;
  }

  const next = { ...subscription, endsAt, status };
  store.setOrderSubscription(order.id, next);

  if (order.livemode && renews(subscription) && endsAt !== null) {
    postToRoom(
      { kind: "office" },
      `👋 ${order.email ?? "A subscriber"}'s subscription to ${JSON.stringify(order.name)} on ${order.productId} ends ${dayOf(endsAt)}.`,
    );
  }

  return { ...order, subscription: next };
};

const takeRenewal = (invoice: PaidInvoice, first: LinkOrder, delivery: string) => {
  const order: LinkOrder = {
    collectedCents: invoice.amount_paid,
    createdAt: invoice.created * 1000,
    delivery,
    email: invoice.customer_email ?? first.email,
    id: orderIdOf(invoice.id),
    kind: "link",
    livemode: true,
    name: first.name,
    paymentIntent: invoice.payments?.data[0]?.payment.payment_intent ?? null,
    productId: first.productId,
    sessionId: invoice.id,
  };

  raiseDelivery(order, delivery);
  store.recordOrder(order);
  postToRoom(
    { kind: "office" },
    `🔁 ${JSON.stringify(order.name)} renewed for ${formatCents(order.collectedCents)} on ${order.productId}: the founder delivers it.`,
  );
};

const keepRenewals = (invoices: readonly PaidInvoice[], first: LinkOrder, delivery: string) => {
  const kept = new Set(store.listOrders().map((o) => o.sessionId));

  for (const invoice of invoices) {
    if (invoice.billing_reason === "subscription_cycle" && !kept.has(invoice.id)) {
      takeRenewal(invoice, first, delivery);
    }
  }
};

const takeRenewals = async (order: Subscriber, { id, latestInvoice }: SubscriptionStanding) => {
  const key = getSecret(STRIPE_SECRET_KEY);

  if (
    key === null ||
    order.kind !== "link" ||
    !order.livemode ||
    order.delivery === null ||
    latestInvoice === null ||
    latestInvoice === order.subscription.invoicesReadTo
  ) {
    return;
  }

  const read = await subscriptionInvoices(key, id);

  if (read.kind !== "ok") {
    report("renewals", new Error(`${id}'s invoices could not be read: ${read.reason}`));

    return;
  }

  keepRenewals(read.value.paid, order, order.delivery);

  if (read.value.settled) {
    const now = subscriberOf(id)?.subscription ?? order.subscription;
    store.setOrderSubscription(order.id, { ...now, invoicesReadTo: latestInvoice });
  }
};

const readSubscriber = async (standing: SubscriptionStanding) => {
  const order = subscriberOf(standing.id);

  if (order === undefined) {
    return;
  }

  try {
    await takeRenewals(noteStanding(order, standing), standing);
  } catch (error) {
    report(`subscription ${standing.id}`, error);
  }
};

const readMoved = async (key: string, id: string) => {
  const read = await readSubscription(key, id);

  if (read.kind === "ok") {
    await readSubscriber(read.value);
  } else {
    report("subscriptions", new Error(`${id} could not be read: ${read.reason}`));
  }
};

/**
 * Read where each subscription the company sold stands, and hand the founder what they owe each
 * buyer whose subscription renewed. A subscription the product serves by itself, or Whop does,
 * needs nothing here. Stripe's invoices are read only once it has a new one, from its first, so no
 * renewal is missed however long the app was closed. One the founder moved to another price at
 * Stripe is listed under none of ours, so it is read by its id. Reads nothing while the company has
 * sold none.
 */
export const readSubscribers = async () => {
  if (subscribers().length === 0) {
    return;
  }

  const listed = new Set<string>();
  const unreadLinks = new Set<string>();

  for (const held of store.paymentLinks()) {
    const read = reads(held) ? await subscriptionsOn(held) : null;

    if (read === null) {
      continue;
    }

    if (read.kind !== "ok") {
      report("subscriptions", new Error(`${held.link.id} could not be read: ${read.reason}`));
      unreadLinks.add(held.link.id);
      continue;
    }

    for (const standing of read.value) {
      listed.add(standing.id);
      await readSubscriber(standing);
    }
  }

  const key = getSecret(STRIPE_SECRET_KEY);

  if (key === null) {
    return;
  }

  const live = !isTestKey(key);

  for (const { kind, livemode, subscription } of subscribers()) {
    if (
      kind === "link" &&
      livemode === live &&
      !listed.has(subscription.id) &&
      !unreadLinks.has(subscription.linkId)
    ) {
      await readMoved(key, subscription.id);
    }
  }
};

const cardToStop = (order: Subscriber, why: string) => {
  const vendor = orderVendor(order);
  raiseOrderCard(
    { kind: "order", orderId: order.id, trouble: "stop its subscription" },
    {
      action: `Cancel ${order.email ?? "a buyer"}'s subscription to ${JSON.stringify(order.name)} in ${vendor}`,
      draft: null,
      instructions: `${order.productId} is retired, but ${vendor} would not stop subscription ${order.subscription.id} for IdleBiz: ${why}. Until it is cancelled, ${vendor} goes on charging them for a product nobody runs. In ${vendor}'s dashboard, open ${vendor === "Whop" ? "Memberships" : "Subscriptions"}, find ${order.subscription.id} and cancel it at the end of the period they paid for. Press Done once it is cancelled.`,
    },
  );
};

const handOver = (order: Subscriber, why: string) => {
  if (order.livemode) {
    cardToStop(order, why);
  }

  store.setOrderSubscription(order.id, { ...order.subscription, handedOver: true });
};

/**
 * Stop every subscription to a retired product renewing, at the end of the period its buyer paid
 * for, so nobody goes on paying for what nobody runs. One its vendor refuses to stop goes to the
 * founder; while a vendor does not answer, the next sweep asks it again.
 */
export const stopRetiredSubscriptions = async () => {
  const due = subscribers().filter(
    ({ productId, subscription }) =>
      store.isRetiredProduct(productId) && renews(subscription) && !subscription.handedOver,
  );

  const silent = new Set<LinkVendor>();

  for (const order of due) {
    const vendor = orderVendor(order);

    if (silent.has(vendor) || keyWithheld(vendor)) {
      continue;
    }

    const stopped = await stopRenewing(vendor, order.subscription.id);

    switch (stopped.kind) {
      case "ok": {
        noteStanding(order, stopped.value);
        break;
      }

      case "down": {
        silent.add(vendor);
        break;
      }

      case "refused":
      case "missing":
      case "rejected": {
        handOver(order, stopped.reason);
        break;
      }

      default: {
        return unreachable(stopped);
      }
    }
  }
};
