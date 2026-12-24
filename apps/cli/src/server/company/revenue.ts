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
 * While it is not `traced`, some of it may be a product's or a bet's that nothing says, so only the
 * total is whole.
 */
export interface Revenue {
  total: number;
  byProduct: ReadonlyMap<string, number>;
  byBet: ReadonlyMap<string, readonly KeptMoney[]>;
  traced: boolean;
}

/** Bucket `money` in one pass, so the company's total and its products' can never disagree. */
export const revenueOf = (money: readonly TaggedMoney[], traced: boolean): Revenue => {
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

  return { byBet, byProduct, total: cents / 100, traced };
};

/** What `betId` brought in up to `until`, in dollars. */
export const keptBy = (revenue: Revenue, betId: string, until: number) =>
  (revenue.byBet.get(betId) ?? [])
    .filter(({ created }) => created <= until)
    .reduce((cents, money) => cents + money.cents, 0) / 100;
