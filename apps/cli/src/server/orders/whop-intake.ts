import { formatCents } from "@repo/domain/format";
import { postToRoom } from "../company/room.ts";
import { report } from "../lib/report.ts";
import * as store from "../store/store.ts";
import { inWhopSandbox } from "../whop/api.ts";
import { whopCredential } from "../whop/key.ts";
import type { WhopOffer } from "../whop/offer-record.ts";
import { whopPayments } from "../whop/sales.ts";
import type { WhopPayment } from "../whop/sales.ts";
import { noteSale } from "./note-sale.ts";
import { orderIdOf } from "./order.ts";
import type { WhopOrder } from "./order.ts";

const orderOf = (payment: WhopPayment, offer: WhopOffer): WhopOrder => {
  const order: WhopOrder = {
    collectedCents: payment.paidCents,
    createdAt: payment.paidAt,
    email: payment.email,
    id: orderIdOf(payment.membershipId ?? payment.id),
    kind: "whop",
    livemode: offer.livemode,
    name: offer.name,
    offerId: offer.id,
    paymentIntent: null,
    productId: offer.productId,
    sessionId: payment.id,
  };

  if (offer.every !== null && payment.membershipId !== null) {
    order.subscription = {
      endsAt: null,
      handedOver: false,
      id: payment.membershipId,
      linkId: offer.id,
      status: "active",
    };
  }

  return order;
};

const take = (payment: WhopPayment, offer: WhopOffer) => {
  const order = orderOf(payment, offer);
  store.recordOrder(order);

  const sold = `💵 Sold ${JSON.stringify(order.name)} for ${formatCents(order.collectedCents)} on ${order.productId} through Whop`;

  if (!order.livemode) {
    postToRoom({ kind: "office" }, `${sold} (its sandbox: nobody paid).`);

    return;
  }

  const text = `${sold}, which gave them access.`;
  postToRoom({ kind: "office" }, text);
  noteSale(
    order.id,
    order.productId,
    `${text} Buyer: ${order.email ?? "no email given"}.`,
    order.email,
  );
};

/**
 * Keep an order for each buyer of the company's offers on Whop. Whop lets them in and mails them
 * itself, so none is owed anything here; a renewal is money (company/metrics.ts), not a buyer.
 */
export const takeWhopSales = async () => {
  const credential = whopCredential();

  if (credential === null) {
    return;
  }

  const kept = new Set(store.listOrders().map((o) => o.id));

  for (const offer of store.listWhopOffers()) {
    if (offer.livemode === inWhopSandbox()) {
      continue;
    }

    const read = await whopPayments(credential, offer.whopProductId);

    if (read.kind !== "ok") {
      report("whop sales", new Error(`${offer.id} could not be read: ${read.reason}`));
      continue;
    }

    for (const payment of read.value) {
      const id = orderIdOf(payment.membershipId ?? payment.id);

      if (!kept.has(id)) {
        kept.add(id);

        try {
          take(payment, offer);
        } catch (error) {
          report(`whop payment ${payment.id}`, error);
        }
      }
    }
  }
};
