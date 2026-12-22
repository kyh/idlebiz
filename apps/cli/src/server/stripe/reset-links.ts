import { formatUsd } from "@repo/domain/format";
import { linkVendor } from "./link-record.ts";
import type { CompanyLink, LinkVendor } from "./link-record.ts";
import { renews } from "../orders/order.ts";
import type { Order } from "../orders/order.ts";
import { RefusalError } from "../refusal.ts";
import * as store from "../store/store.ts";
import { stopRenewing, subscriptionsOn, switchOffLink } from "./switch-off.ts";

let resetting = false;
const linksInMaking = new Set<Promise<void>>();

/**
 * Mark a signed payment link in the making, from asking Stripe until it is recorded, and answer
 * the call that ends it. A reset waits for each before it switches off the company's links, and
 * refuses a new one: a link Stripe makes once the save is gone would take money nothing records.
 */
export const makingPaymentLink = (): (() => void) => {
  if (resetting) {
    throw new RefusalError(
      "Nothing was made: the founder is resetting the company, and the save that would record a payment link is being deleted.",
    );
  }

  const made: PromiseWithResolvers<void> = Promise.withResolvers();
  linksInMaking.add(made.promise);

  return () => {
    linksInMaking.delete(made.promise);
    made.resolve();
  };
};

const stillRenewing = async (held: CompanyLink) => {
  const { link } = held;
  const named = `${JSON.stringify(link.name)} (${link.id})`;
  const sold = await subscriptionsOn(held);

  if (sold === null) {
    return [];
  }

  if (sold.kind !== "ok") {
    return [`every subscription to ${named}: ${sold.reason}`];
  }

  const listed = new Set(sold.value.map(({ id }) => id));

  const moved = store
    .listOrders()
    .flatMap((o) =>
      o.kind === "link" && o.subscription?.linkId === held.link.id ? [o.subscription] : [],
    )
    .filter(({ id }) => !listed.has(id));

  const left: string[] = [];

  for (const { id } of [...sold.value, ...moved].filter(renews)) {
    const stopped = await stopRenewing(linkVendor(held), id);

    if (stopped.kind !== "ok") {
      left.push(`${id} to ${named}: ${stopped.reason}`);
    }
  }

  return left;
};

const BY_HAND = {
  Stripe: {
    links: "in Stripe's dashboard, open Payment links and deactivate each",
    subscriptions:
      "in Stripe's dashboard, open Subscriptions and cancel each at the end of its period",
  },
  Whop: {
    links: "in Whop's dashboard, open Products and archive each one's price",
    subscriptions: "in Whop's dashboard, open Memberships and cancel each at the end of its period",
  },
} satisfies Record<LinkVendor, { links: string; subscriptions: string }>;

const VENDORS = ["Stripe", "Whop"] as const satisfies readonly LinkVendor[];

type LeftAt = Readonly<Record<LinkVendor, string[]>>;

const told = (left: LeftAt, what: string, byHand: "links" | "subscriptions") =>
  VENDORS.flatMap((vendor) =>
    left[vendor].length === 0
      ? []
      : [`${what}: ${BY_HAND[vendor][byHand]}. ${left[vendor].join("; ")}.`],
  );

/**
 * Before a reset deletes the save, switch off with the founder's keys every live payment link the
 * company still sells through, one at a time as the sweep does: once the save is gone nothing
 * records a link, ships its prints or hands its buyers what they paid for, so it first waits for
 * each link still in the making (`makingPaymentLink`). Each subscription stops at the end of the
 * period its buyer paid for. Answers what the founder must still do by hand (links left on,
 * subscriptions still renewing, paid prints Printful never confirmed and the founder has not settled, paid
 * orders whose card is still open), or null when nothing is left.
 */
export const switchOffBeforeReset = async () => {
  resetting = true;
  await Promise.all(linksInMaking);

  if (store.getCompany() === null) {
    return null;
  }

  const leftOn: LeftAt = { Stripe: [], Whop: [] };
  const renewing: LeftAt = { Stripe: [], Whop: [] };

  for (const held of store.paymentLinks()) {
    const { link } = held;

    if (!link.livemode || link.state.kind === "switched-off") {
      continue;
    }

    const done = await switchOffLink(held);

    if (done.kind !== "off") {
      leftOn[linkVendor(held)].push(
        `${JSON.stringify(link.name)} ${link.url} (${link.id}): ${done.reason}`,
      );
    }
  }

  for (const held of store.paymentLinks()) {
    if (held.link.livemode) {
      renewing[linkVendor(held)].push(...(await stillRenewing(held)));
    }
  }

  const paid = store.listOrders().filter((o) => o.livemode);

  const openCards = store
    .listOpenTasks()
    .flatMap((t) => (t.origin === "order" && t.state.kind === "blocked" ? [t] : []));

  const cardOf = (o: Order) =>
    openCards.find(({ subject }) => subject.kind === "order" && subject.orderId === o.id)?.title;

  const unsent = paid.flatMap((o) =>
    o.kind === "sale" &&
    o.stage.kind !== "confirmed" &&
    (o.stage.kind !== "held" || cardOf(o) !== undefined)
      ? [
          `${o.recipient.name} (${o.email ?? "no email"}), checkout ${o.sessionId}, paid ${formatUsd(o.collectedCents / 100)}`,
        ]
      : [],
  );

  const waiting = paid.flatMap((o) => {
    const card = cardOf(o);

    if (card === undefined || (o.kind === "sale" && o.stage.kind !== "confirmed")) {
      return [];
    }

    const what = o.kind === "link" || o.kind === "whop" ? `${JSON.stringify(o.name)}, ` : "";
    const owed = o.kind === "link" && o.delivery !== null ? `, owed: ${o.delivery}` : "";

    return [
      `${card}: ${what}${o.email ?? "no email"}, checkout ${o.sessionId}, paid ${formatUsd(o.collectedCents / 100)}${owed}`,
    ];
  });

  const left = [
    ...told(leftOn, "These payment links still take money", "links"),
    ...told(renewing, "These subscriptions still charge their buyers", "subscriptions"),
    ...(unsent.length === 0
      ? []
      : [
          `These paid prints were never confirmed at Printful: confirm each one's draft in Printful's dashboard where it has one, place it there by hand where it has none, or refund it in Stripe. ${unsent.join("; ")}.`,
        ]),
    ...(waiting.length === 0
      ? []
      : [
          `These paid orders still wait on you, as their cards said: deliver or settle each one, or refund it where it was paid. ${waiting.join("; ")}.`,
        ]),
  ];

  return left.length === 0 ? null : left.join("\n\n");
};
