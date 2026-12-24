import { z } from "zod";
import { BillingPeriodSchema, LinkCoreSchema } from "../stripe/link-record.ts";

/** Whop's id for an account, which every offer and key belongs to. */
export const WhopAccountIdSchema = z.string().regex(/^biz_\w+$/u);

/**
 * offers/<id>.json: something the company sells on Whop, which hosts it and lets each buyer in.
 * It is a payment link like Stripe's: `id` is Whop's own for the price its buyers pay, which also
 * names the file, `url` the checkout, and `livemode` false for one made in Whop's sandbox. `accountId`
 * is the Whop account that sells it, whose key alone reads and stops it; `opened`
 * is false until Whop has put it on sale; `every`
 * is how often each buyer is charged again, or null when they pay once, and `whopProductId` Whop's
 * id for what the price sells, which every payment and membership names.
 */
export const WhopOfferSchema = LinkCoreSchema.extend({
  accountId: WhopAccountIdSchema,
  betId: z.string().nullable(),
  cents: z.number().int().positive(),
  createdAt: z.number(),
  every: BillingPeriodSchema.nullable(),
  id: z.string().regex(/^plan_\w+$/u),
  opened: z.boolean(),
  whopProductId: z.string().regex(/^prod_\w+$/u),
});

export type WhopOffer = z.infer<typeof WhopOfferSchema>;
