import { z } from "zod";
import type { VendorAnswer } from "../lib/vendor-call.ts";
import type { SubscriptionStanding } from "../stripe/subscriptions.ts";
import { answeringWhop, everyWhopRow, whopGet, whopPatch } from "./api.ts";
import type { WhopCredential } from "./api.ts";

const MoneySchema = z.object({ amount: z.string(), currency: z.string() }).nullish();

const PaymentSchema = z.object({
  created_at: z.string(),
  customer_email: z.string().nullish(),
  id: z.string().min(1),
  membership_id: z.string().nullish(),
  paid_at: z.string().nullish(),
  refunded_amount: MoneySchema,
  tax: z.object({ amount: MoneySchema, refunded_amount: MoneySchema }).nullish(),
  total: MoneySchema,
});

/**
 * Money a buyer paid through Whop. `membershipId` is the access it bought, which every renewal of
 * it names too; `paidCents` what they paid less the sales tax in it, in USD cents, 0 when it settled
 * in another currency; and `keptCents` that less what was refunded of it.
 */
export interface WhopPayment {
  id: string;
  membershipId: string | null;
  email: string | null;
  paidAt: number;
  paidCents: number;
  keptCents: number;
}

const usdCents = (money: z.infer<typeof MoneySchema>) =>
  money?.currency.toLowerCase() === "usd" ? Math.round(Number(money.amount) * 100) : 0;

const paymentOf = (row: z.infer<typeof PaymentSchema>): WhopPayment => {
  const paidCents = Math.max(0, usdCents(row.total) - usdCents(row.tax?.amount));
  const refunded = usdCents(row.refunded_amount) - usdCents(row.tax?.refunded_amount);

  return {
    email: row.customer_email ?? null,
    id: row.id,
    keptCents: Math.max(0, paidCents - refunded),
    membershipId: row.membership_id ?? null,
    paidAt: Date.parse(row.paid_at ?? row.created_at),
    paidCents,
  };
};

const listOf = ({ accountId }: WhopCredential, whopProductId: string) =>
  new URLSearchParams({ account_id: accountId, product_id: whopProductId });

/** Every payment Whop collected for `whopProductId`, oldest first. */
export const whopPayments = (
  credential: WhopCredential,
  whopProductId: string,
): Promise<VendorAnswer<WhopPayment[]>> =>
  answeringWhop("payments", async () => {
    const query = listOf(credential, whopProductId);
    query.set("status", "paid");

    const rows = await everyWhopRow(credential.key, `/payments?${query.toString()}`, PaymentSchema);

    return rows.map(paymentOf).toSorted((a, b) => a.paidAt - b.paidAt);
  });

const MembershipSchema = z.object({
  cancel_at_period_end: z.boolean(),
  canceled_at: z.string().nullish(),
  current_period_end: z.string().nullish(),
  id: z.string().min(1),
  status: z.string().min(1),
});

const ENDED = new Set(["canceled", "expired", "completed"]);

const standingOf = (row: z.infer<typeof MembershipSchema>): SubscriptionStanding => {
  const ends =
    row.cancel_at_period_end || ENDED.has(row.status)
      ? (row.current_period_end ?? row.canceled_at ?? null)
      : null;

  return {
    endsAt: ends === null ? null : Date.parse(ends),
    id: row.id,
    latestInvoice: null,
    status: row.status,
  };
};

/** Where each buyer's access to `whopProductId` stands, ended ones included; a checkout nobody paid is left out. */
export const whopMemberships = (
  credential: WhopCredential,
  whopProductId: string,
): Promise<VendorAnswer<SubscriptionStanding[]>> =>
  answeringWhop("memberships", async () => {
    const rows = await everyWhopRow(
      credential.key,
      `/memberships?${listOf(credential, whopProductId).toString()}`,
      MembershipSchema,
    );

    return rows.filter(({ status }) => status !== "drafted").map(standingOf);
  });

/** Where one buyer's access stands. */
export const whopMembership = (
  key: string,
  id: string,
): Promise<VendorAnswer<SubscriptionStanding>> =>
  answeringWhop("membership", async () =>
    standingOf(
      MembershipSchema.parse(await whopGet(key, `/memberships/${encodeURIComponent(id)}`)),
    ),
  );

/** Stop a membership renewing: its buyer keeps access until the period they paid for ends, and is charged no more. */
export const cancelWhopMembership = (
  key: string,
  id: string,
): Promise<VendorAnswer<SubscriptionStanding>> =>
  answeringWhop("membership cancel", async () =>
    standingOf(
      MembershipSchema.parse(
        await whopPatch(key, `/memberships/${encodeURIComponent(id)}`, {
          cancel_at_period_end: true,
        }),
      ),
    ),
  );
