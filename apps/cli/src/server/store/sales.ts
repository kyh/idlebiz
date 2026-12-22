import { unreachable } from "@repo/domain/errors";
import { existsSync } from "node:fs";
import { readJsonFile, writeJsonFile } from "../lib/fs.ts";
import { linkFile, listingFile, orderFile, ordersCursorFile, whopOfferFile } from "../paths.ts";
import { uniqueSlug } from "./slugs.ts";
import { z } from "zod";
import type { ChargeLink, CompanyLink, LinkState, Listing } from "../stripe/link-record.ts";
import type { LinkOrder, Order, OrderSubscription, Sale } from "../orders/order.ts";
import type { WhopOffer } from "../whop/offer-record.ts";
import { current, maybeCurrent, recordIn } from "./state.ts";
import { requireMadeProduct } from "./products.ts";

export const listListings = (): Listing[] => [...current().listings];

/** Listing ids are unique across the company's products (`newListingId`). */
export const getListing = (id: string) => current().listings.find((l) => l.id === id) ?? null;

/**
 * A new listing's id: its name's slug, free among every product's listings, skipped ones on disk
 * and those still being made. Held until `releaseListingId`, once the listing is kept or never made.
 */
export const newListingId = (name: string) => {
  const { listings, pendingListings } = current();

  const id = uniqueSlug(name, [...listings.map((l) => l.id), ...pendingListings], (slug) =>
    existsSync(listingFile(slug)),
  );

  pendingListings.add(id);

  return id;
};

export const releaseListingId = (id: string) => {
  maybeCurrent()?.pendingListings.delete(id);
};

const saveListing = (listing: Listing) => {
  writeJsonFile(listingFile(listing.id), listing);
};

/**
 * A listing Stripe already sells through its link, so the cache keeps it even when the save
 * throws, and even when its product retired while Stripe made it: money may come through that
 * link either way, until the sweep switches it off.
 */
export const recordListing = (listing: Listing) => {
  requireMadeProduct(listing.productId);
  const { listings } = current();

  if (listings.some((l) => l.id === listing.id)) {
    throw new Error(`a listing ${listing.id} is already kept`);
  }

  listings.push(listing);
  saveListing(listing);
};

export const listChargeLinks = (): ChargeLink[] => [...current().links];

export const getChargeLink = (id: string) => current().links.find((l) => l.id === id) ?? null;

const saveChargeLink = (link: ChargeLink) => {
  writeJsonFile(linkFile(link.id), link);
};

/**
 * A create_payment_link link Stripe already sells through, so the cache keeps it even when the
 * save throws, and even when its product retired while Stripe made it: the sweep must still find
 * it to switch it off.
 */
export const recordChargeLink = (link: ChargeLink) => {
  requireMadeProduct(link.productId);
  const { links } = current();

  if (links.some((l) => l.id === link.id)) {
    throw new Error(`a payment link ${link.id} is already kept`);
  }

  links.push(link);
  saveChargeLink(link);
};

export const listWhopOffers = (): WhopOffer[] => [...current().offers];

const saveWhopOffer = (offer: WhopOffer) => {
  writeJsonFile(whopOfferFile(offer.id), offer);
};

/** An offer Whop already sells, kept as `recordChargeLink` keeps a link. */
export const recordWhopOffer = (offer: WhopOffer) => {
  requireMadeProduct(offer.productId);
  const { offers } = current();

  if (offers.some((o) => o.id === offer.id)) {
    throw new Error(`an offer ${offer.id} is already kept`);
  }

  offers.push(offer);
  saveWhopOffer(offer);
};

/** Every payment link the company made: a listing's, create_payment_link's and sell_on_whop's alike. */
export const paymentLinks = (): CompanyLink[] => {
  const { links, listings, offers } = current();

  return [
    ...listings.map((listing): CompanyLink => ({
      kind: "print",
      link: {
        ...listing.paymentLink,
        livemode: listing.livemode,
        name: listing.name,
        productId: listing.productId,
      },
      listing,
    })),
    ...links.map((link): CompanyLink => ({ kind: "charge", link })),
    ...offers.map((link): CompanyLink => ({ kind: "whop", link })),
  ];
};

/** What retiring a link's product did to it where it was made. It happened, so the cache keeps it even when the save throws. */
export const setLinkState = (held: CompanyLink, state: LinkState) => {
  const { links, listings, offers } = current();

  switch (held.kind) {
    case "charge": {
      recordIn(links, held.link.id, { state }, saveChargeLink);
      break;
    }

    case "whop": {
      recordIn(offers, held.link.id, { state }, saveWhopOffer);
      break;
    }

    case "print": {
      const cached = listings.find((l) => l.id === held.listing.id);

      if (cached === undefined) {
        throw new Error(`no listing ${held.listing.id} is kept`);
      }

      recordIn(listings, cached.id, { paymentLink: { ...cached.paymentLink, state } }, saveListing);
      break;
    }

    default: {
      return unreachable(held);
    }
  }
};

export const listOrders = (): Order[] => [...current().orders];

const saveOrder = (order: Order) => {
  writeJsonFile(orderFile(order.id), order);
};

/**
 * A paid checkout, kept before Printful hears of it: a save that throws leaves it unkept, and
 * nothing is sent for it, so a restart always finds what it may already have sent. Only a sale
 * needs its listing: an unreadable order may be one whose listing this save lost.
 */
export const recordOrder = (order: Order) => {
  const { orders } = current();

  if (order.kind === "sale" && getListing(order.listingId)?.productId !== order.productId) {
    throw new Error(`no listing ${order.listingId} of ${order.productId} is kept`);
  }

  if (orders.some((o) => o.id === order.id)) {
    throw new Error(`order ${order.id} is already kept`);
  }

  saveOrder(order);
  orders.push(order);
};

/**
 * What Printful did with a sale. It happened, so the cache keeps it even when the save throws,
 * and the next write carries it.
 */
export const updateSale = (
  id: string,
  patch: Partial<Pick<Sale, "costCents" | "printfulStatus" | "stage">>,
) => {
  const { orders } = current();
  const idx = orders.findIndex((o) => o.id === id);
  const sale = orders[idx];

  if (sale?.kind !== "sale") {
    throw new Error(`no sale ${id} is kept`);
  }

  const next: Sale = { ...sale, ...patch };
  orders[idx] = next;
  saveOrder(next);

  return next;
};

/** What became of an order paid through a create_payment_link link. It happened, so the cache keeps it even when the save throws. */
export const updateLinkOrder = (id: string, patch: Partial<Pick<LinkOrder, "mail">>): LinkOrder => {
  const { orders } = current();
  const idx = orders.findIndex((o) => o.id === id);
  const order = orders[idx];

  if (order?.kind !== "link") {
    throw new Error(`no payment link order ${id} is kept`);
  }

  const next: LinkOrder = { ...order, ...patch };
  orders[idx] = next;
  saveOrder(next);

  return next;
};

/** Where the subscription an order began stands now. It happened, so the cache keeps it even when the save throws. */
export const setOrderSubscription = (id: string, subscription: OrderSubscription) => {
  const { orders } = current();
  const idx = orders.findIndex((o) => o.id === id);
  const order = orders[idx];

  if (order?.kind !== "link" && order?.kind !== "whop") {
    throw new Error(`no order ${id} that begins a subscription is kept`);
  }

  const next = { ...order, subscription };
  orders[idx] = next;
  saveOrder(next);
};

const OrdersCursorSchema = z.object({
  byKey: z.record(z.string(), z.number().int()),
  renewalsByKey: z.record(z.string(), z.number().int()).optional(),
});

/**
 * How far each key (`readerOf`) has read, in Stripe's seconds: every checkout made before `byKey`
 * is kept, and so is every renewal owed a delivery that was paid before `renewalsByKey`, which is
 * absent before the first renewals read.
 */
export type OrdersCursor = z.infer<typeof OrdersCursorSchema>;

/** Null before the first read. */
export const ordersCursor = () => readJsonFile(ordersCursorFile(), OrdersCursorSchema);

export const setOrdersCursor = (cursor: OrdersCursor) => {
  current();
  writeJsonFile(ordersCursorFile(), OrdersCursorSchema.parse(cursor));
};

/** Where work no bet pays for lands: the product that has waited longest for a ship. */
export const attentionProduct = () => {
  const { products } = current();

  return products.toSorted((a, b) => (a.lastShipAt ?? 0) - (b.lastShipAt ?? 0))[0] ?? null;
};
