import { createHash } from "node:crypto";
import { z } from "zod";

const OrderIdSchema = z.string().regex(/^[\w-]{1,32}$/u);

/** Printful's external id for a checkout: its hash, since a session id is longer than the 32 characters Printful keeps. */
export const orderIdOf = (sessionId: string) =>
  createHash("sha256").update(sessionId).digest("base64url").slice(0, 32);

const RecipientSchema = z.object({
  address1: z.string(),
  address2: z.string().nullable(),
  city: z.string(),
  countryCode: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  stateCode: z.string(),
  zip: z.string(),
});

export type Recipient = z.infer<typeof RecipientSchema>;

const OrderStageSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("received"), tries: z.number().int().nonnegative() }),
  z.object({
    checks: z.number().int().nonnegative(),
    kind: z.literal("pricing"),
    printfulId: z.number().int(),
  }),
  z.object({ kind: z.literal("confirmed"), printfulId: z.number().int() }),
  z.object({ kind: z.literal("held"), printfulId: z.number().int().nullable(), why: z.string() }),
  z.object({ kind: z.literal("test"), printfulId: z.number().int() }),
]);

const Paid = {
  collectedCents: z.number().int().nonnegative(),
  createdAt: z.number(),
  email: z.string().nullable(),
  id: OrderIdSchema,
  livemode: z.boolean(),
  paymentIntent: z.string().nullable(),
  productId: z.string().min(1),
  sessionId: z.string().min(1),
};

const ENDED = new Set(["canceled", "completed", "expired", "incomplete_expired"]);

const OrderSubscriptionSchema = z.object({
  endsAt: z.number().nullable(),
  handedOver: z.boolean(),
  id: z.string().min(1),
  invoicesReadTo: z.string().optional(),
  linkId: z.string(),
  status: z.string().min(1),
});

/**
 * The subscription an order began, at Stripe or, for a `whop` order, a membership at Whop.
 * `status` is their own word (active, past_due, canceled…);
 * `endsAt` is when it stops, or stopped, once someone cancelled it, null while it goes on renewing;
 * `linkId` is the payment link it was bought through, which keeps its price and period;
 * `invoicesReadTo` is its newest Stripe invoice once every one up to it is settled and its renewals
 * are kept, absent until then; and `handedOver` says its product retired and a card asks the
 * founder to stop it, since they would not for IdleBiz.
 */
export type OrderSubscription = z.infer<typeof OrderSubscriptionSchema>;

type Standing = Pick<OrderSubscription, "endsAt" | "status">;

/** Whether a subscription will charge its buyer again: it was not cancelled, and has not ended. */
export const renews = ({ endsAt, status }: Standing) => endsAt === null && !ENDED.has(status);

/** Whether a subscription's buyer is still owed the product at `now`: it renews, or was cancelled with paid time left. */
export const runsAt = ({ endsAt, status }: Standing, now: number) =>
  !ENDED.has(status) && (endsAt === null || endsAt > now);

const BuyerMailSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("due"),
    opened: z.boolean(),
    tries: z.number().int().nonnegative(),
  }),
  z.object({ at: z.number(), kind: z.literal("sent") }),
  z.object({ kind: z.literal("failed"), why: z.string() }),
]);

/**
 * The mail that tells a buyer how they get what they paid for: `due` until it is out, `tries`
 * tracking beats so far and `opened` once the page their link opens let them in, and `failed` once IdleBiz gave up and handed it to the founder.
 */
export type BuyerMail = z.infer<typeof BuyerMailSchema>;

/** orders/<id>.json, beside the products rather than in one: a retired product's orders still ship. */
export const OrderSchema = z.discriminatedUnion("kind", [
  z.object({
    ...Paid,
    /** What Printful charges for it, in cents, once it has priced the draft. */
    costCents: z.number().int().nonnegative().nullable(),
    kind: z.literal("sale"),
    listingId: z.string().min(1),
    /** Printful's own status (draft, pending, fulfilled, failed…) as last read; `deleted` once Printful no longer has it. */
    printfulStatus: z.string().nullable(),
    quantity: z.number().int().positive(),
    recipient: RecipientSchema,
    stage: OrderStageSchema,
    variant: z.object({ id: z.number().int().positive(), label: z.string() }),
  }),
  z.object({
    ...Paid,
    kind: z.literal("unreadable"),
    listingId: z.string().min(1),
    why: z.string(),
  }),
  z.object({
    ...Paid,
    access: z.url().optional(),
    delivery: z.string().nullable(),
    kind: z.literal("link"),
    mail: BuyerMailSchema.optional(),
    name: z.string(),
    subscription: OrderSubscriptionSchema.optional(),
  }),
  z.object({
    ...Paid,
    kind: z.literal("whop"),
    name: z.string(),
    offerId: z.string().min(1),
    subscription: OrderSubscriptionSchema.optional(),
  }),
]);

export type Order = z.infer<typeof OrderSchema>;

export type Sale = Extract<Order, { kind: "sale" }>;

/**
 * An order paid through a create_payment_link link. `access` is where the buyer opens what they
 * bought, their own checkout session in it, absent when the link lands nowhere; `mail` is absent
 * when none is owed (a test-mode sale, a renewal, a buyer who gave no email); and `subscription`
 * when it was paid once, or is a renewal, whose first order carries it.
 */
export type LinkOrder = Extract<Order, { kind: "link" }>;

/**
 * A sale on Whop, which let the buyer in and mails them itself: `sessionId` is Whop's payment, and
 * `subscription` is absent when it was paid once.
 */
export type WhopOrder = Extract<Order, { kind: "whop" }>;
