import { z } from "zod";
import { countsTestMoney } from "../../env.ts";
import { HttpError } from "../lib/http.ts";
import { STRIPE_SECRET_KEY, VERCEL_TOKEN } from "../vault/names.ts";
import { getSecret } from "../vault/vault.ts";
import { isTestKey, stripeGet } from "../stripe/api.ts";
import { paidInvoices } from "../stripe/subscriptions.ts";
import type { PaidInvoice } from "../stripe/subscriptions.ts";
import { linkVendor } from "../stripe/link-record.ts";
import type { CompanyLink, LinkVendor } from "../stripe/link-record.ts";
import type { Bet } from "@repo/domain/bets";
import type { Product } from "@repo/domain/domain";
import type { JsonValue } from "@repo/domain/json";
import { webAnalyticsVisitors } from "../vercel/projects.ts";
import { keptBy, revenueOf } from "./revenue.ts";
import type { Revenue, TaggedMoney } from "./revenue.ts";
import { readWhopRevenue, whopCounts } from "./whop-revenue.ts";
import type { WhopRead } from "./whop-revenue.ts";

interface RealSnapshot {
  users: number | null;
  revenue: number | null;
  productUsers: ReadonlyMap<string, number | null>;
  productRevenue: ReadonlyMap<string, number | null>;
  betReadings: ReadonlyMap<string, BetRead>;
  stripe: StripeAnswer | null;
}

interface BetRead {
  reading: number | null;
  at: number;
}

/**
 * Stripe took the key, turned it away (401/403), or never answered, which says nothing either way.
 * It may take the key for charges and not for the invoices that say whose a subscription's money
 * is: `no-invoices` when it turned that read away, `invoices-unanswered` when it did not answer it.
 */
export type StripeAnswer =
  | "accepted"
  | "refused"
  | "no-invoices"
  | "invoices-unanswered"
  | "unanswered";

const StripeChargePageSchema = z.object({
  data: z
    .array(
      z.object({
        amount_captured: z.number().optional(),
        amount_refunded: z.number().optional(),
        captured: z.boolean().optional(),
        created: z.number(),
        currency: z.string().optional(),
        id: z.string().optional(),
        livemode: z.boolean().optional(),
        metadata: z.record(z.string(), z.string()).optional(),
        paid: z.boolean().optional(),
        payment_intent: z.string().nullish(),
      }),
    )
    .default([]),
  has_more: z.boolean().default(false),
});

const MAX_CHARGE_PAGES = 100;

type Tags = Readonly<Record<string, string>>;

const NO_TAGS: ReadonlyMap<string, Tags> = new Map();

const subscriptionTags = (invoices: readonly PaidInvoice[]): ReadonlyMap<string, Tags> =>
  new Map(
    invoices.flatMap(({ parent, payments }) => {
      const tags = parent?.subscription_details?.metadata;

      return tags
        ? (payments?.data ?? []).flatMap(({ payment }) =>
            payment.payment_intent ? [[payment.payment_intent, tags] as const] : [],
          )
        : [];
    }),
  );

/**
 * Money kept, in dollars, from one read of every charge: what USD charges
 * captured less what they refunded, bucketed by product tag in the same pass so
 * the company's total and its products' can never disagree. An authorization,
 * or the part of one left uncaptured, is not money, and another currency's
 * minor units are not cents, so neither counts; nor does a test-mode charge
 * unless `countTest`, since nobody paid it. Null when the read is
 * incomplete — a page that cannot be parsed, or more pages than the cap — so
 * half a total never overwrites the last good one. A charge with no tag of its own takes the one
 * `tagged` holds for its payment. While `tagged` is null, unread, such a charge may be a
 * subscriber's, and `untraced` holds when each was made: the total is whole, but no product's part
 * is, nor that of a bet whose window one falls in.
 */
export const sumCharges = async (
  fetchPage: (after: string | null) => Promise<JsonValue>,
  countTest: boolean,
  tagged: ReadonlyMap<string, Tags> | null = NO_TAGS,
): Promise<Revenue | null> => {
  const money: TaggedMoney[] = [];
  const untraced: number[] = [];
  let after: string | null = null;

  for (let i = 0; i < MAX_CHARGE_PAGES; i += 1) {
    const page = StripeChargePageSchema.safeParse(await fetchPage(after));

    if (!page.success) {
      return null;
    }

    for (const ch of page.data.data) {
      if (
        ch.paid === true &&
        ch.captured === true &&
        ch.currency === "usd" &&
        (ch.livemode === true || countTest)
      ) {
        const kept = (ch.amount_captured ?? 0) - (ch.amount_refunded ?? 0);
        const created = ch.created * 1000;
        const tags = { ...tagged?.get(ch.payment_intent ?? ""), ...ch.metadata };
        money.push({ bet: tags.bet, cents: kept, created, product: tags.product });

        if (tagged === null && tags.product === undefined) {
          untraced.push(created);
        }
      }
    }

    after = page.data.has_more ? (page.data.data.at(-1)?.id ?? null) : null;

    if (after === null) {
      return revenueOf(money, untraced);
    }
  }

  return null;
};

const stripeCharges = (
  key: string,
  since: number | null,
  countTest: boolean,
  tagged: ReadonlyMap<string, Tags> | null,
) => {
  const created = since === null ? "" : `&created[gte]=${Math.floor(since / 1000)}`;

  return sumCharges(
    (after) =>
      stripeGet(key, `/v1/charges?limit=100${created}${after ? `&starting_after=${after}` : ""}`),
    countTest,
    tagged,
  );
};

interface StripeSnapshot {
  at: number;
  charges: Revenue | null;
  bets: Revenue | null;
  answer: StripeAnswer;
}

/**
 * The key revenue is read with: the founder's own, which makes every payment link, so its
 * account is the one a bet's tagged money lands on.
 */
export const stripeCredential = () => getSecret(STRIPE_SECRET_KEY);

const countsNoMoney = (key: string) => !countsTestMoney() && isTestKey(key);

/** Whether Stripe is read with a key in test mode, whose charges count for nothing. */
export const stripeInTestMode = () => {
  const key = stripeCredential();

  return key !== null && countsNoMoney(key);
};

const betOf = (held: CompanyLink) => (held.kind === "print" ? held.listing.betId : held.link.betId);

const sellersOf = (bet: Bet, links: readonly CompanyLink[]): ReadonlySet<LinkVendor> =>
  new Set(links.flatMap((held) => (betOf(held) === bet.id ? [linkVendor(held)] : [])));

const stripeRefusal = () => {
  const key = stripeCredential();

  if (key === null) {
    return 'No source reads revenue yet — request_integration "stripe" for the founder to add the Stripe key IdleBiz charges with in the Setup window, or "whop" to sell there. Then measure_bet again.';
  }

  return countsNoMoney(key)
    ? 'Stripe is in test mode — no charge counts. Ask the founder to swap the Stripe key IdleBiz charges with for a live one in the Setup window (request_integration "stripe"), then measure_bet again.'
    : null;
};

const whopRefusal = () =>
  whopCounts()
    ? null
    : 'This bet sells on Whop, whose sales IdleBiz has no live key to read — request_integration "whop" for the founder to add one in the Setup window, then measure_bet again.';

const moneyRefusal = (sellers: ReadonlySet<LinkVendor>) => {
  if (sellers.size === 0) {
    return whopCounts() ? null : stripeRefusal();
  }

  return (
    (sellers.has("Stripe") ? stripeRefusal() : null) ?? (sellers.has("Whop") ? whopRefusal() : null)
  );
};

/**
 * Why no source would read what `bet` claims, in the words the lead should act
 * on, or null when one can: for money, a key for each of who `links` say sells for it, or for
 * either while nobody does yet; its product's Vercel project for visitors. A window over a number nothing reads could only
 * close on no reading at all.
 */
export const measureRefusal = (
  bet: Bet,
  product: Product | null,
  links: readonly CompanyLink[],
) => {
  if (bet.claim.metric === "revenue") {
    return moneyRefusal(sellersOf(bet, links));
  }

  return product?.vercel && getSecret(VERCEL_TOKEN)
    ? null
    : `No source reads users of ${product?.name ?? bet.productId} yet — ask the founder to bind Vercel to it (request_integration "vercel"), then measure_bet again.`;
};

const STRIPE_TTL_MS = 10 * 60_000;

let stripeRead: {
  countTest: boolean;
  key: string;
  noMoney: boolean;
  since: number | null;
  snapshot: StripeSnapshot;
} | null = null;

/** Drop the kept read, so the next pulse asks Stripe again whatever key it reads with. */
export const forgetStripeRead = () => {
  stripeRead = null;
};

const settled = <T>(read: PromiseSettledResult<T | null>) =>
  read.status === "fulfilled" ? read.value : null;

const refusedRead = (read: PromiseSettledResult<unknown>) =>
  read.status === "rejected" && read.reason instanceof HttpError && read.reason.refused;

const answerOf = (
  charges: PromiseSettledResult<unknown>,
  invoices: PromiseSettledResult<unknown>,
): StripeAnswer => {
  if (charges.status === "rejected") {
    return refusedRead(charges) ? "refused" : "unanswered";
  }

  if (invoices.status === "rejected") {
    return refusedRead(invoices) ? "no-invoices" : "invoices-unanswered";
  }

  return "accepted";
};

const stripeSnapshot = async (
  key: string | null,
  since: number | null,
  closes: readonly number[],
  subscribed: boolean,
): Promise<StripeSnapshot> => {
  const now = Date.now();

  if (key === null) {
    return { answer: "unanswered", at: now, bets: null, charges: null };
  }

  const countTest = countsTestMoney();
  const noMoney = countsNoMoney(key);

  const kept =
    stripeRead?.key === key &&
    stripeRead.since === since &&
    stripeRead.countTest === countTest &&
    stripeRead.noMoney === noMoney
      ? stripeRead.snapshot
      : null;

  if (
    kept &&
    now - kept.at < STRIPE_TTL_MS &&
    !closes.some((until) => kept.at < until && until <= now)
  ) {
    return kept;
  }

  const [invoices] = await Promise.allSettled([
    subscribed ? paidInvoices(key).then(subscriptionTags) : NO_TAGS,
  ]);

  const tagged = settled(invoices);

  const reads = await Promise.allSettled([
    stripeCharges(key, null, countTest, tagged),
    since === null || noMoney ? null : stripeCharges(key, since, countTest, tagged),
  ]);

  const [charges, bets] = reads;

  const snapshot: StripeSnapshot = {
    answer: answerOf(charges, invoices),
    at: now,
    bets: settled(bets),
    charges: settled(charges),
  };

  if ([invoices, ...reads].every((read) => read.status === "fulfilled" || refusedRead(read))) {
    stripeRead = { countTest, key, noMoney, since, snapshot };
  }

  return snapshot;
};

const productVisitors = async (
  products: readonly Product[],
  token: string | null,
): Promise<{ each: Map<string, number | null>; total: number | null }> => {
  const bound = products.flatMap(({ id, vercel }) => (vercel ? [{ id, vercel }] : []));

  const counts = await Promise.all(
    bound.map(({ vercel }) =>
      token ? webAnalyticsVisitors(vercel, token) : Promise.resolve(null),
    ),
  );

  const each = new Map(bound.map(({ id }, i) => [id, counts[i] ?? null]));
  const known = counts.filter((n): n is number => n !== null);

  return {
    each,
    total:
      known.length > 0 && known.length === counts.length ? known.reduce((a, b) => a + b, 0) : null,
  };
};

interface Source {
  vendor: LinkVendor;
  at: number;
  all: Revenue | null;
  bets: Revenue | null;
}

type Money = readonly Source[];

const summed = (parts: readonly (number | null)[]) =>
  parts.length === 0 || parts.includes(null)
    ? null
    : parts.reduce<number>((sum, part) => sum + (part ?? 0), 0);

const moneyFrom = (stripe: StripeSnapshot, whop: WhopRead | null, viaStripe: boolean): Money => [
  ...(viaStripe || whop === null
    ? [{ all: stripe.charges, at: stripe.at, bets: stripe.bets, vendor: "Stripe" as const }]
    : []),
  ...(whop === null
    ? []
    : [{ all: whop.revenue, at: whop.at, bets: whop.revenue, vendor: "Whop" as const }]),
];

const moneyOf = (bet: Bet, money: Money, links: readonly CompanyLink[]): Money => {
  const sellers = sellersOf(bet, links);
  const own = money.filter(({ vendor }) => sellers.has(vendor));

  return own.length === 0 ? money : own;
};

const betReading = async (
  bet: Bet,
  products: readonly Product[],
  money: Money,
  vercelToken: string | null,
  now: number,
): Promise<BetRead> => {
  const closes = bet.state.kind === "measuring" ? bet.state.until : Infinity;

  if (bet.claim.metric === "revenue") {
    return {
      at: Math.min(...money.map(({ at }) => at)),
      reading: summed(money.map(({ bets }) => bets && keptBy(bets, bet, closes))),
    };
  }

  const deploy = products.find((p) => p.id === bet.productId)?.vercel;

  return {
    at: now,
    reading:
      deploy && vercelToken
        ? await webAnalyticsVisitors(deploy, vercelToken, {
            span: { since: bet.createdAt, until: Math.min(now, closes) },
            under: bet.claim.landingPath,
          })
        : null,
  };
};

const revenueSince = (bets: readonly Bet[]) => {
  const opened = bets.flatMap((bet) => (bet.claim.metric === "revenue" ? [bet.createdAt] : []));

  return opened.length > 0 ? Math.min(...opened) : null;
};

const revenueCloses = (bets: readonly Bet[]) =>
  bets.flatMap((bet) =>
    bet.claim.metric === "revenue" && bet.state.kind === "measuring" ? [bet.state.until] : [],
  );

/**
 * `key` is the founder's `stripeCredential`; `bets` are the live ones: a closed bet's number is
 * settled. `links` are the company's, which say what else is read for its money: the invoices of a
 * subscription sold through Stripe, and Whop's payments for what it sells there. A company's money
 * is known only when everyone who takes some was read, and a bet's when everyone who sells for it was.
 */
export const fetchRealMetrics = async (
  key: string | null,
  products: readonly Product[],
  bets: readonly Bet[],
  links: readonly CompanyLink[] = [],
): Promise<RealSnapshot> => {
  const now = Date.now();
  const vercelToken = getSecret(VERCEL_TOKEN);

  const [stripe, whop, vercel] = await Promise.all([
    stripeSnapshot(
      key,
      revenueSince(bets),
      revenueCloses(bets),
      links.some((held) => held.kind === "charge" && held.link.subscription !== undefined),
    ),
    readWhopRevenue(
      links.flatMap((held) => (held.kind === "whop" ? [held.link] : [])),
      revenueCloses(bets),
    ),
    productVisitors(products, vercelToken),
  ]);

  const money = moneyFrom(
    stripe,
    whop,
    (key !== null && !countsNoMoney(key)) ||
      links.some(({ kind, link }) => kind !== "whop" && link.livemode),
  );

  const readings = await Promise.all(
    bets.map(async (bet): Promise<[string, BetRead]> => [
      bet.id,
      await betReading(bet, products, moneyOf(bet, money, links), vercelToken, now),
    ]),
  );

  return {
    betReadings: new Map(readings),
    productRevenue: new Map(
      products.map((p) => [
        p.id,
        summed(
          money.map(({ all }) =>
            all?.untraced.length === 0 ? (all.byProduct.get(p.id) ?? 0) : null,
          ),
        ),
      ]),
    ),
    productUsers: vercel.each,
    revenue: summed(money.map(({ all }) => all && all.total)),
    stripe: key === null ? null : stripe.answer,
    users: vercel.total,
  };
};
