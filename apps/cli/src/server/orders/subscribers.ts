import type { OrderCardSubject } from "@repo/domain/domain";
import { unreachable } from "@repo/domain/errors";
import { formatCents } from "@repo/domain/format";
import { postToRoom } from "../company/room.ts";
import { report } from "../lib/report.ts";
import * as store from "../store/store.ts";
import { isTestKey } from "../stripe/api.ts";
import { subscriptionInvoices } from "../stripe/subscriptions.ts";
import type { PaidInvoice, SubscriptionStanding } from "../stripe/subscriptions.ts";
import { linkVendor } from "../stripe/link-record.ts";
import type { CompanyLink, LinkVendor } from "../stripe/link-record.ts";
import { outOfReach, stopRenewing, subscriptionAt, subscriptionsOn } from "../stripe/switch-off.ts";
import { inWhopSandbox } from "../../env.ts";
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

const subscriberOf = (id: string): Subscriber | undefined =>
  subscribers().find(({ subscription }) => subscription.id === id);

const sellsSubscription = (held: CompanyLink) =>
  (held.kind === "charge" && held.link.subscription !== undefined) ||
  (held.kind === "whop" && held.link.every !== null);

interface SoldAt {
  livemode: boolean;
  productId: string;
  vendor: LinkVendor;
}

const readable = ({ livemode, vendor }: Pick<SoldAt, "livemode" | "vendor">) => {
  if (vendor === "Whop") {
    return whopCredential() !== null && livemode !== inWhopSandbox();
  }

  const key = getSecret(STRIPE_SECRET_KEY);

  return key !== null && livemode !== isTestKey(key);
};

const unreadable = (vendor: LinkVendor) =>
  ({ kind: "refused", reason: `IdleBiz has no ${vendor} key it can use for them` }) as const;

interface SoldSubscription extends SoldAt {
  name: string;
  standing: SubscriptionStanding;
}

interface SoldSubscriptions {
  read: SoldSubscription[];
  unread: { vendor: LinkVendor; what: string; why: string }[];
}

/**
 * Every subscription the company sold that `asked` picks, as Stripe or Whop has it now, never as an
 * order last kept it: each link's are listed, which finds one no order holds yet, and one an order
 * holds that no list named, since the founder moved it to another price or the list was not
 * answered, is read by its id. `unread` names what neither answered for, a key of the other mode
 * included.
 */
export const soldSubscriptions = async (
  asked: (from: SoldAt) => boolean,
): Promise<SoldSubscriptions> => {
  const sold: SoldSubscriptions = { read: [], unread: [] };
  const answered = new Set<string>();
  const unreadLinks = new Set<string>();

  for (const held of store.paymentLinks()) {
    const { link } = held;
    const { livemode, productId } = link;
    const vendor = linkVendor(held);

    if (!sellsSubscription(held) || !asked({ livemode, productId, vendor })) {
      continue;
    }

    const name = `${JSON.stringify(link.name)} (${link.id})`;

    const read = readable({ livemode, vendor }) ? await subscriptionsOn(held) : unreadable(vendor);

    if (read === null) {
      continue;
    }

    if (read.kind !== "ok") {
      sold.unread.push({ vendor, what: `every subscription to ${name}`, why: read.reason });
      unreadLinks.add(link.id);
      continue;
    }

    for (const standing of read.value) {
      answered.add(standing.id);
      sold.read.push({ livemode, name, productId, standing, vendor });
    }
  }

  for (const order of subscribers()) {
    const { livemode, name: item, productId } = order;
    const { id, linkId } = order.subscription;
    const vendor = orderVendor(order);

    if (answered.has(id) || !asked({ livemode, productId, vendor })) {
      continue;
    }

    const name = `${JSON.stringify(item)} (${linkId})`;

    const read = readable({ livemode, vendor })
      ? await subscriptionAt(vendor, id)
      : unreadable(vendor);

    if (read.kind === "ok") {
      sold.read.push({ livemode, name, productId, standing: read.value, vendor });
    } else if (!unreadLinks.has(linkId)) {
      sold.unread.push({ vendor, what: `${id} to ${name}`, why: read.reason });
    }
  }

  return sold;
};

/** How many subscribers a product still owes, or `unread`, `why` in words the lead can act on. */
export type OwedSubscribers = { kind: "read"; count: number } | { kind: "unread"; why: string };

/** Count the live subscribers `productId` still owes at `now`, those who cancelled with paid time left included. */
export const owedSubscribers = async (productId: string, now: number): Promise<OwedSubscribers> => {
  const sold = await soldSubscriptions((from) => from.livemode && from.productId === productId);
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

interface ToStop {
  buyer: string;
  id: string;
  name: string;
  productId: string;
  vendor: LinkVendor;
}

const cardToStop = (
  subject: OrderCardSubject,
  { buyer, id, name, productId, vendor }: ToStop,
  why: string,
) => {
  raiseOrderCard(subject, {
    action: `Cancel ${buyer}'s subscription to ${name} in ${vendor}`,
    draft: null,
    instructions: `${productId} is retired, but ${vendor} would not stop subscription ${id} for IdleBiz: ${why}. Until it is cancelled, ${vendor} goes on charging them for a product nobody runs. In ${vendor}'s dashboard, open ${vendor === "Whop" ? "Memberships" : "Subscriptions"}, find ${id} and cancel it at the end of the period they paid for. Press Done once it is cancelled.`,
  });
};

const stopUnkept = async ({ livemode, name, productId, standing, vendor }: SoldSubscription) => {
  if (!store.isRetiredProduct(productId) || !renews(standing)) {
    return;
  }

  const { id } = standing;
  const stopped = await stopRenewing(vendor, id);

  if (stopped.kind === "ok") {
    postToRoom(
      { kind: "office" },
      `🔌 Stopped subscription ${id} to ${name}, sold on retired ${productId}: it charges its buyer no more.`,
    );
  } else if (stopped.kind !== "down" && livemode) {
    cardToStop(
      { kind: "subscription-left-on", subscriptionId: id },
      { buyer: "a buyer", id, name, productId, vendor },
      stopped.reason,
    );
  }
};

const readSubscriber = async (sold: SoldSubscription) => {
  const { standing } = sold;
  const order = subscriberOf(standing.id);

  try {
    if (order === undefined) {
      await stopUnkept(sold);

      return;
    }

    await takeRenewals(noteStanding(order, standing), standing);
  } catch (error) {
    report(`subscription ${standing.id}`, error);
  }
};

/**
 * Read where each subscription the company sold stands, and hand the founder what they owe each
 * buyer whose subscription renewed. A subscription the product serves by itself, or Whop does,
 * needs nothing here. Stripe's invoices are read only once it has a new one, from its first, so no
 * renewal is missed however long the app was closed. One no order holds, as while its vendor refuses
 * to list the sales, is stopped here once its product retired: `stopRetiredSubscriptions` walks
 * orders.
 */
export const readSubscribers = async () => {
  const sold = await soldSubscriptions(readable);

  for (const { what, why } of sold.unread) {
    report("subscriptions", new Error(`${what} could not be read: ${why}`));
  }

  for (const subscription of sold.read) {
    await readSubscriber(subscription);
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
        vendor: orderVendor(order),
      },
      why,
    );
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

    if (silent.has(vendor) || outOfReach(vendor, order.livemode)) {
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
