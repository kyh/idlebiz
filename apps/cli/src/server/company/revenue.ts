import type { Bet } from "@repo/domain/bets";

/** Money kept from one payment, in cents, and what it was tagged for. */
export interface TaggedMoney {
  cents: number;
  created: number;
  product: string | undefined;
  bet: string | undefined;
}

interface KeptMoney {
  cents: number;
  created: number;
}

/**
 * What the company kept, in dollars; a bet's payments stay apart, since its window cuts them off.
 * `untraced` is when each payment came that may be a product's or a bet's though nothing says so:
 * with any, only the total is whole.
 */
export interface Revenue {
  total: number;
  byProduct: ReadonlyMap<string, number>;
  byBet: ReadonlyMap<string, readonly KeptMoney[]>;
  untraced: readonly number[];
}

/** Bucket `money` in one pass, so the company's total and its products' can never disagree. */
export const revenueOf = (money: readonly TaggedMoney[], untraced: readonly number[]): Revenue => {
  let cents = 0;
  const byProduct = new Map<string, number>();
  const byBet = new Map<string, KeptMoney[]>();

  for (const { bet, cents: kept, created, product } of money) {
    cents += kept;

    if (product !== undefined) {
      byProduct.set(product, (byProduct.get(product) ?? 0) + kept / 100);
    }

    if (bet !== undefined) {
      const filed = byBet.get(bet) ?? [];
      filed.push({ cents: kept, created });
      byBet.set(bet, filed);
    }
  }

  return { byBet, byProduct, total: cents / 100, untraced };
};

/** What `bet` brought in up to `until`, in dollars, or null while an untraced payment in its window may be its own. */
export const keptBy = (revenue: Revenue, bet: Bet, until: number) =>
  revenue.untraced.some((created) => created >= bet.createdAt && created <= until)
    ? null
    : (revenue.byBet.get(bet.id) ?? [])
        .filter(({ created }) => created <= until)
        .reduce((cents, money) => cents + money.cents, 0) / 100;
