import { unreachable } from "@repo/domain/errors";
import { formatCents } from "@repo/domain/format";
import { postToRoom } from "../company/room.ts";
import { report } from "../lib/report.ts";
import * as store from "../store/store.ts";
import { isTestKey } from "../stripe/api.ts";
import {
  cancelAtPeriodEnd,
  readSubscription,
  readSubscriptions,
  subscriptionInvoices,
} from "../stripe/subscriptions.ts";
import type { PaidInvoice, SubscriptionStanding } from "../stripe/subscriptions.ts";
import { STRIPE_SECRET_KEY } from "../vault/names.ts";
import { getSecret } from "../vault/vault.ts";
import { raiseDelivery, raiseOrderCard } from "./card.ts";
import { orderIdOf, renews, runsAt } from "./order.ts";
import type { LinkOrder, OrderSubscription } from "./order.ts";

type Subscriber = LinkOrder & { subscription: OrderSubscription };

const subscribers = (): Subscriber[] =>
  store
    .listOrders()
    .filter(
      (order): order is Subscriber => order.kind === "link" && order.subscription !== undefined,
    );

const subscriberOf = (id: string) =>
  subscribers().find(({ subscription }) => subscription.id === id);

/** How many subscribers a product still owes, or `unread`, `why` in words the lead can act on. */
export type OwedSubscribers = { kind: "read"; count: number } | { kind: "unread"; why: string };

/**
 * Count the live subscribers `productId` still owes at `now`, those who cancelled with paid time
 * left included. Asks Stripe itself, since one who bought in the last half hour is on no order yet.
 */
export const owedSubscribers = async (productId: string, now: number): Promise<OwedSubscribers> => {
  const standings = new Map<string, Pick<OrderSubscription, "endsAt" | "status">>(
    subscribers()
      .filter((order) => order.productId === productId && order.livemode)
      .map(({ subscription }) => [subscription.id, subscription]),
  );

  const key = getSecret(STRIPE_SECRET_KEY);

  for (const link of store.listChargeLinks()) {
    if (link.productId !== productId || !link.livemode || link.subscription === undefined) {
      continue;
    }

    if (key === null || isTestKey(key)) {
      return { kind: "unread", why: "IdleBiz has no live Stripe key to ask with" };
    }

    const read = await readSubscriptions(key, link.subscription.priceId);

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
  store.updateLinkOrder(order.id, { subscription: next });

  if (order.livemode && renews(subscription) && endsAt !== null) {
    postToRoom(
      { kind: "office" },
      `👋 ${order.email ?? "A subscriber"}'s subscription to ${JSON.stringify(order.name)} on ${order.productId} ends ${dayOf(endsAt)}.`,
    );
  }

  return { ...order, subscription: next };
};

const takeRenewal = (invoice: PaidInvoice, first: Subscriber, delivery: string) => {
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

const keepRenewals = (invoices: readonly PaidInvoice[], first: Subscriber, delivery: string) => {
  const kept = new Set(store.listOrders().map((o) => o.sessionId));

  for (const invoice of invoices) {
    if (invoice.billing_reason === "subscription_cycle" && !kept.has(invoice.id)) {
      takeRenewal(invoice, first, delivery);
    }
  }
};

const takeRenewals = async (
  key: string,
  order: Subscriber,
  { id, latestInvoice }: SubscriptionStanding,
) => {
  const { delivery, subscription } = order;

  if (
    !order.livemode ||
    delivery === null ||
    latestInvoice === null ||
    latestInvoice === subscription.invoicesReadTo
  ) {
    return;
  }

  const read = await subscriptionInvoices(key, id);

  if (read.kind !== "ok") {
    report("renewals", new Error(`${id}'s invoices could not be read: ${read.reason}`));

    return;
  }

  keepRenewals(read.value.paid, order, delivery);

  if (read.value.settled) {
    const now = subscriberOf(id)?.subscription ?? subscription;
    store.updateLinkOrder(order.id, { subscription: { ...now, invoicesReadTo: latestInvoice } });
  }
};

const readSubscriber = async (key: string, standing: SubscriptionStanding) => {
  const order = subscriberOf(standing.id);

  if (order === undefined) {
    return;
  }

  try {
    await takeRenewals(key, noteStanding(order, standing), standing);
  } catch (error) {
    report(`subscription ${standing.id}`, error);
  }
};

const readMoved = async (key: string, id: string) => {
  const read = await readSubscription(key, id);

  if (read.kind === "ok") {
    await readSubscriber(key, read.value);
  } else {
    report("subscriptions", new Error(`${id} could not be read: ${read.reason}`));
  }
};

/**
 * Read where each subscription the company sold stands, and hand the founder what they owe each
 * buyer whose subscription renewed. A subscription the product serves by itself needs nothing
 * here: its server asks Stripe. Its invoices are read only once it has a new one, from its first, so
 * no renewal is missed however long the app was closed. One the founder moved to another price is
 * listed under none of ours, so it is read by its id. Reads nothing while the company has sold none.
 */
export const readSubscribers = async () => {
  const key = getSecret(STRIPE_SECRET_KEY);

  if (key === null || subscribers().length === 0) {
    return;
  }

  const live = !isTestKey(key);
  const listed = new Set<string>();
  const unreadLinks = new Set<string>();

  for (const link of store.listChargeLinks()) {
    if (link.subscription === undefined || link.livemode !== live) {
      continue;
    }

    const read = await readSubscriptions(key, link.subscription.priceId);

    if (read.kind !== "ok") {
      report("subscriptions", new Error(`${link.id} could not be read: ${read.reason}`));
      unreadLinks.add(link.id);
      continue;
    }

    for (const standing of read.value) {
      listed.add(standing.id);
      await readSubscriber(key, standing);
    }
  }

  for (const { livemode, subscription } of subscribers()) {
    if (
      livemode === live &&
      !listed.has(subscription.id) &&
      !unreadLinks.has(subscription.linkId)
    ) {
      await readMoved(key, subscription.id);
    }
  }
};

const cardToStop = (order: Subscriber, why: string) => {
  raiseOrderCard(
    { kind: "order", orderId: order.id, trouble: "stop its subscription" },
    {
      action: `Cancel ${order.email ?? "a buyer"}'s subscription to ${JSON.stringify(order.name)} in Stripe`,
      draft: null,
      instructions: `${order.productId} is retired, but Stripe would not stop subscription ${order.subscription.id} for IdleBiz: ${why}. Until it is cancelled, Stripe goes on charging them for a product nobody runs. In Stripe's dashboard, open Subscriptions, find ${order.subscription.id} and cancel it at the end of the period they paid for. Press Done once it is cancelled.`,
    },
  );
};

const handOver = (order: Subscriber, why: string) => {
  if (order.livemode) {
    cardToStop(order, why);
  }

  store.updateLinkOrder(order.id, {
    subscription: { ...order.subscription, handedOver: true },
  });
};

/**
 * Stop every subscription to a retired product renewing, at the end of the period its buyer paid
 * for, so nobody goes on paying for what nobody runs. One Stripe refuses to stop goes to the
 * founder; while Stripe does not answer, the next sweep asks again.
 */
export const stopRetiredSubscriptions = async (key: string | null) => {
  const due = subscribers().filter(
    ({ productId, subscription }) =>
      store.isRetiredProduct(productId) && renews(subscription) && !subscription.handedOver,
  );

  for (const order of due) {
    if (key === null) {
      handOver(order, "IdleBiz has no Stripe key");
      continue;
    }

    const stopped = await cancelAtPeriodEnd(key, order.subscription.id);

    switch (stopped.kind) {
      case "ok": {
        noteStanding(order, stopped.value);
        break;
      }

      case "down": {
        return;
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
