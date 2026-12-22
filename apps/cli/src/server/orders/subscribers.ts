import { unreachable } from "@repo/domain/errors";
import { formatCents } from "@repo/domain/format";
import { postToRoom } from "../company/room.ts";
import { report } from "../lib/report.ts";
import * as store from "../store/store.ts";
import { answeringStripe, isTestKey, readerOf } from "../stripe/api.ts";
import { paidInvoices } from "../stripe/subscriptions.ts";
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

const DAY_MS = 24 * 3_600_000;
const LATE_PAYMENT_MS = 60 * DAY_MS;
const RENEWALS_SPAN_MS = 30 * DAY_MS;
const MAX_SPANS_A_BEAT = 4;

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

const noteStanding = (order: Subscriber, { endsAt, status }: SubscriptionStanding) => {
  const { subscription } = order;

  if (subscription.endsAt === endsAt && subscription.status === status) {
    return;
  }

  store.setOrderSubscription(order.id, { ...subscription, endsAt, status });

  if (order.livemode && renews(subscription) && endsAt !== null) {
    postToRoom(
      { kind: "office" },
      `👋 ${order.email ?? "A subscriber"}'s subscription to ${JSON.stringify(order.name)} on ${order.productId} ends ${dayOf(endsAt)}.`,
    );
  }
};

const readStandings = async () => {
  const byId = new Map(subscribers().map((order) => [order.subscription.id, order]));

  for (const held of store.paymentLinks()) {
    const read = reads(held) ? await subscriptionsOn(held) : null;

    if (read === null) {
      continue;
    }

    if (read.kind !== "ok") {
      report("subscriptions", new Error(`${held.link.id} could not be read: ${read.reason}`));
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

const renewalsFrom = (readTo: number | undefined, owed: readonly LinkOrder[]) =>
  readTo === undefined
    ? Math.min(...owed.map((order) => order.createdAt))
    : readTo * 1000 - LATE_PAYMENT_MS;

const noteRenewalsRead = (reader: string, readTo: number) => {
  const cursor = store.ordersCursor();
  const checkoutsReadTo = cursor?.byKey[reader];

  if (cursor && checkoutsReadTo !== undefined) {
    const next = Math.min(checkoutsReadTo, Math.floor(readTo / 1000));

    store.setOrdersCursor({
      ...cursor,
      renewalsByKey: {
        ...cursor.renewalsByKey,
        [reader]: Math.max(cursor.renewalsByKey?.[reader] ?? 0, next),
      },
    });
  }
};

type Owed = ReadonlyMap<string, { delivery: string; first: LinkOrder }>;

const keepRenewals = (invoices: readonly PaidInvoice[], owed: Owed) => {
  const kept = new Set(store.listOrders().map((o) => o.sessionId));
  let allKept = true;

  for (const invoice of invoices) {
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
      allKept = false;
    }
  }

  return allKept;
};

const takeRenewals = async (key: string, now: number) => {
  const owed: Owed = new Map(
    subscribers().flatMap((order) =>
      order.kind === "link" && order.livemode && order.delivery !== null
        ? [[order.subscription.id, { delivery: order.delivery, first: order }] as const]
        : [],
    ),
  );

  if (owed.size === 0 || isTestKey(key)) {
    return;
  }

  const reader = readerOf(key);

  let from = renewalsFrom(
    store.ordersCursor()?.renewalsByKey?.[reader],
    [...owed.values()].map(({ first }) => first),
  );

  for (let spans = 0; spans < MAX_SPANS_A_BEAT && from < now; spans += 1) {
    const to = from + RENEWALS_SPAN_MS;
    const span = { from, to: to < now ? to : null };
    const read = await answeringStripe("renewals", () => paidInvoices(key, span));

    if (read.kind !== "ok") {
      report("renewals", new Error(`Stripe's paid invoices could not be read: ${read.reason}`));

      return;
    }

    if (!keepRenewals(read.value, owed)) {
      return;
    }

    noteRenewalsRead(reader, Math.min(to, now));
    from = to;
  }
};

/**
 * Read where each subscription the company sold stands, and hand the founder what they owe each
 * buyer whose subscription renewed. A subscription the product serves by itself, or Whop does,
 * needs nothing here. Reads nothing while the company has sold none.
 */
export const readSubscribers = async (now: number) => {
  if (subscribers().length === 0) {
    return;
  }

  await readStandings();
  const key = getSecret(STRIPE_SECRET_KEY);

  if (key !== null) {
    await takeRenewals(key, now);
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
