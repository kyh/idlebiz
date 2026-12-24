import type { OrderCardSubject } from "@repo/domain/domain";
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

const subscriberOf = (id: string): Subscriber | undefined =>
  subscribers().find(({ subscription }) => subscription.id === id);

const NO_KEY = {
  kind: "refused",
  reason: "IdleBiz has no Stripe key it can use for them",
} as const;

const inMode = (key: string | null, live: boolean) =>
  key !== null && isTestKey(key) !== live ? key : null;

interface SoldSubscription {
  name: string;
  productId: string;
  standing: SubscriptionStanding;
}

interface SoldSubscriptions {
  read: SoldSubscription[];
  unread: { what: string; why: string }[];
}

/**
 * Every subscription the company sold, of one product when it is named, as Stripe has it now,
 * never as an order last kept it: each link's are listed by price, which finds one no order holds
 * yet, and one an order holds that no list named, since the founder moved it to another price or
 * the list was not answered, is read by its id. `unread` names what Stripe
 * did not answer for, everything when `saved` is a key of the other mode, whose empty answer would
 * say nothing about these.
 */
export const soldSubscriptions = async (
  saved: string | null,
  { live, productId }: { live: boolean; productId: string | null },
): Promise<SoldSubscriptions> => {
  const key = inMode(saved, live);
  const sold: SoldSubscriptions = { read: [], unread: [] };
  const answered = new Set<string>();
  const unreadLinks = new Set<string>();

  const asked = (from: { livemode: boolean; productId: string }) =>
    from.livemode === live && (productId === null || from.productId === productId);

  for (const link of store.listChargeLinks().filter(asked)) {
    if (link.subscription === undefined) {
      continue;
    }

    const name = `${JSON.stringify(link.name)} (${link.id})`;
    const read = key === null ? NO_KEY : await readSubscriptions(key, link.subscription.priceId);

    if (read.kind !== "ok") {
      sold.unread.push({ what: `every subscription to ${name}`, why: read.reason });
      unreadLinks.add(link.id);
      continue;
    }

    for (const standing of read.value) {
      answered.add(standing.id);
      sold.read.push({ name, productId: link.productId, standing });
    }
  }

  for (const { name: item, productId: product, subscription } of subscribers().filter(asked)) {
    const { id, linkId } = subscription;

    if (answered.has(id)) {
      continue;
    }

    const name = `${JSON.stringify(item)} (${linkId})`;
    const read = key === null ? NO_KEY : await readSubscription(key, id);

    if (read.kind === "ok") {
      sold.read.push({ name, productId: product, standing: read.value });
    } else if (!unreadLinks.has(linkId)) {
      sold.unread.push({ what: `${id} to ${name}`, why: read.reason });
    }
  }

  return sold;
};

/** How many subscribers a product still owes, or `unread`, `why` in words the lead can act on. */
export type OwedSubscribers = { kind: "read"; count: number } | { kind: "unread"; why: string };

/** Count the live subscribers `productId` still owes at `now`, those who cancelled with paid time left included. */
export const owedSubscribers = async (productId: string, now: number): Promise<OwedSubscribers> => {
  const sold = await soldSubscriptions(getSecret(STRIPE_SECRET_KEY), { live: true, productId });
  const [unread] = sold.unread;

  return unread === undefined
    ? { count: sold.read.filter(({ standing }) => runsAt(standing, now)).length, kind: "read" }
    : { kind: "unread", why: unread.why };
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

const cardToStop = (
  subject: OrderCardSubject,
  { buyer, id, name, productId }: { buyer: string; id: string; name: string; productId: string },
  why: string,
) => {
  raiseOrderCard(subject, {
    action: `Cancel ${buyer}'s subscription to ${name} in Stripe`,
    draft: null,
    instructions: `${productId} is retired, but Stripe would not stop subscription ${id} for IdleBiz: ${why}. Until it is cancelled, Stripe goes on charging them for a product nobody runs. In Stripe's dashboard, open Subscriptions, find ${id} and cancel it at the end of the period they paid for. Press Done once it is cancelled.`,
  });
};

const stopUnkept = async (key: string, { name, productId, standing }: SoldSubscription) => {
  if (!store.isRetiredProduct(productId) || !renews(standing)) {
    return;
  }

  const { id } = standing;
  const stopped = await cancelAtPeriodEnd(key, id);

  if (stopped.kind === "ok") {
    postToRoom(
      { kind: "office" },
      `🔌 Stopped subscription ${id} to ${name}, sold on retired ${productId}: it charges its buyer no more.`,
    );
  } else if (stopped.kind !== "down" && !isTestKey(key)) {
    cardToStop(
      { kind: "subscription-left-on", subscriptionId: id },
      { buyer: "a buyer", id, name, productId },
      stopped.reason,
    );
  }
};

const readSubscriber = async (key: string, sold: SoldSubscription) => {
  const { standing } = sold;
  const order = subscriberOf(standing.id);

  try {
    if (order === undefined) {
      await stopUnkept(key, sold);

      return;
    }

    await takeRenewals(key, noteStanding(order, standing), standing);
  } catch (error) {
    report(`subscription ${standing.id}`, error);
  }
};

/**
 * Read where each subscription the company sold stands, and hand the founder what they owe each
 * buyer whose subscription renewed. A subscription the product serves by itself needs nothing
 * here: its server asks Stripe. Its invoices are read only once it has a new one, from its first, so
 * no renewal is missed however long the app was closed. One no order holds, as while Stripe refuses
 * the checkouts, is stopped here once its product retired: `stopRetiredSubscriptions` walks orders.
 */
export const readSubscribers = async () => {
  const key = getSecret(STRIPE_SECRET_KEY);

  if (key === null) {
    return;
  }

  const sold = await soldSubscriptions(key, { live: !isTestKey(key), productId: null });

  for (const { what, why } of sold.unread) {
    report("subscriptions", new Error(`${what} could not be read: ${why}`));
  }

  for (const subscription of sold.read) {
    await readSubscriber(key, subscription);
  }
};

const handOver = (order: Subscriber, why: string) => {
  if (order.livemode) {
    cardToStop(
      { kind: "order", orderId: order.id, trouble: "stop its subscription" },
      {
        buyer: order.email ?? "a buyer",
        id: order.subscription.id,
        name: JSON.stringify(order.name),
        productId: order.productId,
      },
      why,
    );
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
