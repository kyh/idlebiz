import { countsTestMoney, inWhopSandbox } from "../../env.ts";
import { noteWhopRead, whopCredential } from "../whop/key.ts";
import type { WhopOffer } from "../whop/offer-record.ts";
import { whopPayments } from "../whop/sales.ts";
import { revenueOf } from "./revenue.ts";
import type { Revenue, TaggedMoney } from "./revenue.ts";

/** What Whop took for the company. `revenue` is null when it could not all be read. */
export interface WhopRead {
  at: number;
  revenue: Revenue | null;
}

const TTL_MS = 10 * 60_000;

let kept: { of: string; read: WhopRead } | null = null;

/** Whether a sale on Whop would count now: a key is saved, and not for its sandbox unless a developer counts test money. */
export const whopCounts = () =>
  whopCredential() !== null && (!inWhopSandbox() || countsTestMoney());

/**
 * The money kept from every one of `offers` that counts, credited to the product and bet each was
 * made for, or null when none does. A read is good for ten minutes, unless one of `closes` has
 * passed since. Only IdleBiz's own offers count: the founder may sell more on the same account.
 */
export const readWhopRevenue = async (
  offers: readonly WhopOffer[],
  closes: readonly number[],
): Promise<WhopRead | null> => {
  const counted = offers.filter((offer) => offer.livemode || countsTestMoney());

  if (counted.length === 0) {
    return null;
  }

  const now = Date.now();
  const credential = whopCredential();

  if (credential === null) {
    return { at: now, revenue: null };
  }

  const before = kept;
  const of = [credential.key, ...counted.map((offer) => offer.id)].join(" ");

  if (
    before?.of === of &&
    now - before.read.at < TTL_MS &&
    !closes.some((until) => before.read.at < until && until <= now)
  ) {
    return before.read;
  }

  const money: TaggedMoney[] = [];

  for (const { betId, livemode, productId, whopProductId } of counted) {
    if (livemode === inWhopSandbox()) {
      return { at: now, revenue: null };
    }

    const read = await whopPayments(credential, whopProductId);

    if (read.kind !== "ok") {
      noteWhopRead(credential.key, read.kind === "refused");

      return { at: now, revenue: null };
    }

    money.push(
      ...read.value.map(({ keptCents, paidAt }) => ({
        bet: betId ?? undefined,
        cents: keptCents,
        created: paidAt,
        product: productId,
      })),
    );
  }

  noteWhopRead(credential.key, false);
  const read = { at: now, revenue: revenueOf(money, true) };
  kept = { of, read };

  return read;
};
