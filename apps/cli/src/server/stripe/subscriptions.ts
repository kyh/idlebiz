import { z } from "zod";
import type { VendorAnswer } from "../lib/vendor-call.ts";
import { answeringStripe, stripeGet, stripePost } from "./api.ts";

const PAGE_SIZE = 100;

const everyPage = async <T extends { id: string }>(
  key: string,
  path: string,
  maxPages: number,
  schema: z.ZodType<{ data: T[]; has_more: boolean }>,
) => {
  const rows: T[] = [];
  let after = "";

  for (let page = 0; page < maxPages; page += 1) {
    const { data, has_more: more } = schema.parse(
      await stripeGet(key, `${path}&limit=${PAGE_SIZE}${after}`),
    );

    rows.push(...data);
    const last = data.at(-1);

    if (!more || last === undefined) {
      return rows;
    }

    after = `&starting_after=${last.id}`;
  }

  throw new Error(`Stripe lists more than ${maxPages * PAGE_SIZE} at ${path}`);
};

const PortalSchema = z.object({
  active: z.boolean(),
  id: z.string(),
  login_page: z.object({ url: z.url().nullable() }),
  metadata: z.record(z.string(), z.string()).nullish(),
});

const PortalPageSchema = z.object({ data: z.array(PortalSchema), has_more: z.boolean() });

const PORTAL_TAG = "idlebiz";
const PORTAL_PAGES = 5;

const PORTAL_FORM = {
  "features[invoice_history][enabled]": "true",
  "features[payment_method_update][enabled]": "true",
  "features[subscription_cancel][enabled]": "true",
  "features[subscription_cancel][mode]": "at_period_end",
  "login_page[enabled]": "true",
  [`metadata[${PORTAL_TAG}]`]: "subscribers",
};

/**
 * Stripe's hosted page where any of the company's subscribers signs in with the email they paid
 * with, to see their invoices, change their card or cancel. One serves them all: the one IdleBiz
 * made before, or a new one. Throws as `stripeGet` does.
 */
export const subscriberPage = async (key: string) => {
  const kept = await everyPage(
    key,
    "/v1/billing_portal/configurations?active=true",
    PORTAL_PAGES,
    PortalPageSchema,
  );

  const own = kept.find(
    (portal) => portal.metadata?.[PORTAL_TAG] !== undefined && portal.login_page.url !== null,
  );

  if (own !== undefined) {
    return z.url().parse(own.login_page.url);
  }

  const { body } = await stripePost(key, "/v1/billing_portal/configurations", PORTAL_FORM);

  return z.url().parse(PortalSchema.parse(body).login_page.url);
};

const SubscriptionSchema = z.object({
  cancel_at: z.number().int().nullish(),
  ended_at: z.number().int().nullish(),
  id: z.string(),
  latest_invoice: z.string().nullish(),
  status: z.string().min(1),
});

const SubscriptionPageSchema = z.object({
  data: z.array(SubscriptionSchema),
  has_more: z.boolean(),
});

/**
 * Where a subscription stands at Stripe: its status, when it stops or stopped, null while it
 * renews, and its newest invoice's id, which changes each time it charges again.
 */
export interface SubscriptionStanding {
  id: string;
  status: string;
  endsAt: number | null;
  latestInvoice: string | null;
}

const standingOf = (subscription: z.infer<typeof SubscriptionSchema>): SubscriptionStanding => {
  const ends = subscription.ended_at ?? subscription.cancel_at ?? null;

  return {
    endsAt: ends === null ? null : ends * 1000,
    id: subscription.id,
    latestInvoice: subscription.latest_invoice ?? null,
    status: subscription.status,
  };
};

const SUBSCRIPTION_PAGES = 50;

/** Every subscription ever sold at `priceId`, ended ones included. */
export const readSubscriptions = (
  key: string,
  priceId: string,
): Promise<VendorAnswer<SubscriptionStanding[]>> =>
  answeringStripe("subscriptions", async () => {
    const rows = await everyPage(
      key,
      `/v1/subscriptions?price=${encodeURIComponent(priceId)}&status=all`,
      SUBSCRIPTION_PAGES,
      SubscriptionPageSchema,
    );

    return rows.map(standingOf);
  });

/** One subscription by its id, whatever price it is on now. */
export const readSubscription = (
  key: string,
  id: string,
): Promise<VendorAnswer<SubscriptionStanding>> =>
  answeringStripe("subscription", async () =>
    standingOf(
      SubscriptionSchema.parse(await stripeGet(key, `/v1/subscriptions/${encodeURIComponent(id)}`)),
    ),
  );

/** Stop a subscription renewing: its buyer keeps what they paid for until the period ends, and is charged no more. */
export const cancelAtPeriodEnd = (
  key: string,
  id: string,
): Promise<VendorAnswer<SubscriptionStanding>> =>
  answeringStripe("subscription cancel", async () => {
    const { body } = await stripePost(key, `/v1/subscriptions/${encodeURIComponent(id)}`, {
      cancel_at_period_end: "true",
    });

    return standingOf(SubscriptionSchema.parse(body));
  });

const InvoiceSchema = z.object({
  amount_paid: z.number().int(),
  billing_reason: z.string().nullish(),
  created: z.number().int(),
  currency: z.string(),
  customer_email: z.string().nullish(),
  id: z.string(),
  livemode: z.boolean(),
  parent: z
    .object({
      subscription_details: z
        .object({
          metadata: z.record(z.string(), z.string()).nullish(),
          subscription: z.string(),
        })
        .nullish(),
    })
    .nullish(),
  payments: z
    .object({
      data: z.array(z.object({ payment: z.object({ payment_intent: z.string().nullish() }) })),
    })
    .nullish(),
  status: z.string().nullish(),
});

/** An invoice a subscription's buyer paid, with what ties it to IdleBiz: a renewal's charge carries no tag of its own. */
export type PaidInvoice = z.infer<typeof InvoiceSchema>;

const InvoicePageSchema = z.object({ data: z.array(InvoiceSchema), has_more: z.boolean() });

const INVOICE_PAGES = 100;

/** Every paid invoice on the account. Throws as `stripeGet` does. */
export const paidInvoices = (key: string): Promise<PaidInvoice[]> =>
  everyPage(
    key,
    "/v1/invoices?status=paid&expand[]=data.payments",
    INVOICE_PAGES,
    InvoicePageSchema,
  );

/** What one subscription has charged for: each invoice paid, and whether none of its others may still be. */
export interface SubscriptionInvoices {
  paid: PaidInvoice[];
  settled: boolean;
}

const SETTLED = new Set(["paid", "void"]);

/** Every invoice of the subscription `id`, from its first. */
export const subscriptionInvoices = (
  key: string,
  id: string,
): Promise<VendorAnswer<SubscriptionInvoices>> =>
  answeringStripe("subscription invoices", async () => {
    const invoices = await everyPage(
      key,
      `/v1/invoices?subscription=${encodeURIComponent(id)}&expand[]=data.payments`,
      INVOICE_PAGES,
      InvoicePageSchema,
    );

    return {
      paid: invoices.filter(({ status }) => status === "paid"),
      settled: invoices.every(({ status }) => SETTLED.has(status ?? "")),
    };
  });
