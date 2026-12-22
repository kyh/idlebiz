import { unreachable } from "@repo/domain/errors";
import { formatCents } from "@repo/domain/format";
import { postToRoom } from "../company/room.ts";
import { report } from "../lib/report.ts";
import * as store from "../store/store.ts";
import { answeringStripe, isTestKey } from "../stripe/api.ts";
import { cancelAtPeriodEnd, paidInvoices, readSubscriptions } from "../stripe/subscriptions.ts";
import type { PaidInvoice, SubscriptionStanding } from "../stripe/subscriptions.ts";
import { STRIPE_SECRET_KEY } from "../vault/names.ts";
import { getSecret } from "../vault/vault.ts";
import { raiseDelivery, raiseOrderCard } from "./card.ts";
import { orderIdOf, renews } from "./order.ts";
import type { LinkOrder, OrderSubscription } from "./order.ts";

const RENEWALS_BACK_MS = 60 * 24 * 3_600_000;

type Subscriber = LinkOrder & { subscription: OrderSubscription };

const subscribers = () =>
  store
    .listOrders()
    .filter(
      (order): order is Subscriber => order.kind === "link" && order.subscription !== undefined,
    );

/** The subscribers of `productId` whom Stripe will charge again. */
export const renewingSubscribers = (productId: string) =>
  subscribers().filter((o) => o.productId === productId && o.livemode && renews(o.subscription));

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

const noteStanding = (order: Subscriber, { endsAt, status }: SubscriptionStanding) => {
  const { subscription } = order;

  if (subscription.endsAt === endsAt && subscription.status === status) {
    return;
  }

  store.updateLinkOrder(order.id, { subscription: { ...subscription, endsAt, status } });

  if (order.livemode && renews(subscription) && endsAt !== null) {
    postToRoom(
      { kind: "office" },
      `👋 ${order.email ?? "A subscriber"}'s subscription to ${JSON.stringify(order.name)} on ${order.productId} ends ${dayOf(endsAt)}.`,
    );
  }
};

const readStandings = async (key: string) => {
  const byId = new Map(subscribers().map((order) => [order.subscription.id, order]));
  const live = !isTestKey(key);

  for (const link of store.listChargeLinks()) {
    if (link.subscription === undefined || link.livemode !== live) {
      continue;
    }

    const read = await readSubscriptions(key, link.subscription.priceId);

    if (read.kind !== "ok") {
      report("subscriptions", new Error(`${link.id} could not be read: ${read.reason}`));
      continue;
    }

    for (const standing of read.value) {
      const order = byId.get(standing.id);

      if (order !== undefined) {
        noteStanding(order, standing);
      }
    }
  }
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

const takeRenewals = async (key: string, now: number) => {
  const owed = new Map(
    subscribers().flatMap((order) =>
      order.livemode && order.delivery !== null
        ? [[order.subscription.id, { delivery: order.delivery, first: order }] as const]
        : [],
    ),
  );

  if (owed.size === 0 || isTestKey(key)) {
    return;
  }

  const read = await answeringStripe("renewals", () => paidInvoices(key, now - RENEWALS_BACK_MS));

  if (read.kind !== "ok") {
    report("renewals", new Error(`Stripe's paid invoices could not be read: ${read.reason}`));

    return;
  }

  const kept = new Set(store.listOrders().map((o) => o.sessionId));

  for (const invoice of read.value) {
    const owes = owed.get(invoice.parent?.subscription_details?.subscription ?? "");

    if (
      owes === undefined ||
      invoice.billing_reason !== "subscription_cycle" ||
      kept.has(invoice.id)
    ) {
      continue;
    }

    try {
      takeRenewal(invoice, owes.first, owes.delivery);
    } catch (error) {
      report(`renewal ${invoice.id}`, error);
    }
  }
};

/**
 * Read where each subscription the company sold stands, and hand the founder what they owe each
 * buyer whose subscription renewed. A subscription the product serves by itself needs nothing
 * here: its server asks Stripe. Reads nothing while the company has sold none.
 */
export const readSubscribers = async (now: number) => {
  const key = getSecret(STRIPE_SECRET_KEY);

  if (key === null || subscribers().length === 0) {
    return;
  }

  await readStandings(key);
  await takeRenewals(key, now);
};

const handOver = (order: Subscriber, why: string) => {
  store.updateLinkOrder(order.id, {
    subscription: { ...order.subscription, handedOver: true },
  });

  if (!order.livemode) {
    return;
  }

  raiseOrderCard(
    { kind: "order", orderId: order.id, trouble: "stop its subscription" },
    {
      action: `Cancel ${order.email ?? "a buyer"}'s subscription to ${JSON.stringify(order.name)} in Stripe`,
      draft: null,
      instructions: `${order.productId} is retired, but Stripe would not stop subscription ${order.subscription.id} for IdleBiz: ${why}. Until it is cancelled, Stripe goes on charging them for a product nobody runs. In Stripe's dashboard, open Subscriptions, find ${order.subscription.id} and cancel it at the end of the period they paid for. Press Done once it is cancelled.`,
    },
  );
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
