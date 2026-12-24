import { unreachable } from "@repo/domain/errors";
import { formatCents } from "@repo/domain/format";
import type { ActionAsk, ActionReply, OrderCardSubject } from "@repo/domain/domain";
import { publishActivity } from "../company/activity.ts";
import { postToRoom } from "../company/room.ts";
import { RefusalError } from "../refusal.ts";
import * as store from "../store/store.ts";
import { holdsStripeKey } from "../stripe/api.ts";
import type { LinkVendor } from "../stripe/link-record.ts";
import { refuseHeldKey } from "../vault/refuse-held-key.ts";
import type { LinkOrder, Order } from "./order.ts";

/** Who took an order's money, and holds the subscription it began. */
export const orderVendor = ({ kind }: Pick<Order, "kind">): LinkVendor =>
  kind === "whop" ? "Whop" : "Stripe";

/** How a card names an order: the buyer, what they bought, and where to find its payment. */
export const describeOrder = (order: Order) => {
  const what =
    order.kind === "link" || order.kind === "whop"
      ? JSON.stringify(order.name)
      : (store.getListing(order.listingId)?.name ?? order.listingId);

  const who =
    order.kind === "sale" ? `${order.recipient.name}'s ${what} (${order.variant.label})` : what;

  const email = order.email === null ? "" : `, ${order.email}`;
  const payment = order.paymentIntent ?? order.sessionId;

  return `${who}${email}: paid ${formatCents(order.collectedCents)} on ${order.productId}, ${orderVendor(order)} payment ${payment}`;
};

export const REFUND = "If it can't ship, refund the buyer in Stripe.";

const PUMP_CARD_TITLES = {
  missed: "Paid orders may have been missed",
  "no-email": "Buyers wait for the company's email",
  "no-live-key": "Paid orders wait for a live Stripe account",
  "no-printful-token": "Paid orders wait for a Printful token",
  "unreadable-checkouts": "Paid orders can't be read from Stripe",
} satisfies Record<Extract<OrderCardSubject, { kind: "pump" }>["reason"], string>;

const orderCardTitle = (subject: OrderCardSubject) => {
  switch (subject.kind) {
    case "order": {
      return `Order ${subject.orderId.slice(0, 8)}: ${subject.trouble}`;
    }

    case "link-left-on": {
      return `Switch off payment link ${subject.linkId}`;
    }

    case "subscription-left-on": {
      return `Cancel subscription ${subject.subscriptionId}`;
    }

    case "pump": {
      return PUMP_CARD_TITLES[subject.reason];
    }

    default: {
      return unreachable(subject);
    }
  }
};

/**
 * Hand the founder a card about paid orders: the Inbox shows it beside the team's asks, and
 * the digest counts it. None when one about the same subject still waits.
 */
export const raiseOrderCard = (subject: OrderCardSubject, ask: Omit<ActionAsk, "type">) => {
  const title = orderCardTitle(subject);
  const card = store.raiseOrderCard(subject, title, { ...ask, type: "action" });

  if (card) {
    publishActivity({
      kind: "order.card",
      message: title,
      payload: { open: true, taskId: card.id },
    });
  }

  return card;
};

/** Hand the founder what a payment link's buyer is owed, in the words the link was signed with. */
export const raiseDelivery = (order: LinkOrder, delivery: string) => {
  raiseOrderCard(
    { kind: "order", orderId: order.id, trouble: "deliver it" },
    {
      action: `Send ${order.email ?? "the buyer"} what ${JSON.stringify(order.name)} promised`,
      draft: null,
      instructions: `${describeOrder(order)}. The team says to send: ${delivery} Press Done once it is sent. If you can't deliver it, refund the buyer in Stripe.`,
    },
  );
};

const replyText = (reply: ActionReply) => (reply.kind === "cant" ? reply.reason : reply.note);

const switchedOffByHand = (linkId: string) => {
  const held = store.paymentLinks().find((l) => l.link.id === linkId);

  if (held?.link.state.kind === "left-on") {
    store.setLinkState(held, { at: Date.now(), by: "founder", kind: "switched-off" });
  }
};

/**
 * The founder settled an order card. No run carries it on, so what they said goes to the room,
 * where whoever answers the buyer reads it.
 */
export const settleOrderCard = (taskId: string, reply: ActionReply) => {
  const said = replyText(reply);

  if (holdsStripeKey(said)) {
    throw new RefusalError(
      "Nothing was sent: that holds a Stripe key, and what you type here goes to the team room. IdleBiz takes its keys from the Setup window (⚙ Settings); press Done here with no key.",
    );
  }

  refuseHeldKey(said);
  const card = store.closeOrderCard(taskId);

  if (!card) {
    throw new RefusalError("that order card is already settled");
  }

  if (reply.kind === "done" && card.subject.kind === "link-left-on") {
    switchedOffByHand(card.subject.linkId);
  }

  const told =
    reply.kind === "cant" ? `couldn't — ${said}` : `done${said === "" ? "" : ` — ${said}`}`;

  postToRoom({ kind: "founder" }, `📦 ${card.title}: ${told}`);
  publishActivity({
    kind: "order.card",
    message: card.title,
    payload: { open: false, taskId: card.id },
  });

  return card;
};
