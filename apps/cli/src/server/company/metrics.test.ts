import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { judge } from "@repo/domain/bets";
import type { Bet } from "@repo/domain/bets";
import type { Product } from "@repo/domain/domain";
import {
  fetchRealMetrics,
  measureRefusal,
  stripeCredential,
  stripeInTestMode,
  sumCharges,
} from "./metrics.ts";
import type { ChargeLink } from "../stripe/link-record.ts";
import { tempSave } from "../test-support/save.ts";
import { PRO_LINK } from "../test-support/tools.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";
import { restoreEnv, stubEnv } from "@repo/test-support/env";

afterEach(restoreEnv);

interceptNetwork();

const root = tempSave();
const secretsFile = path.join(root, "vault.json");

const charge = (id: string, amount: number, metadata: Record<string, string> = {}) => ({
  amount,
  amount_captured: amount,
  amount_refunded: 0,
  captured: true,
  created: 1_700_000_000,
  currency: "usd",
  id,
  livemode: true,
  metadata,
  paid: true,
});

const invoice = (id: string, intent: string) => ({
  amount_paid: 900,
  created: 1_700_000_000,
  currency: "usd",
  id,
  livemode: true,
  parent: {
    subscription_details: { metadata: { bet: "pricing", product: "app" }, subscription: "s" },
  },
  payments: { data: [{ payment: { payment_intent: intent } }] },
});

const APP: Product = {
  createdAt: 0,
  description: "the app",
  id: "app",
  lastShipAt: null,
  name: "App",
  revenueUsd: null,
  ships: 0,
  users: null,
  vercel: null,
  workspaceDir: "/tmp/app",
};

const SUBSCRIPTION_LINK: ChargeLink = {
  ...PRO_LINK,
  subscription: {
    every: "month",
    manageUrl: "https://billing.stripe.com/p/login/acme",
    priceId: "price_1",
  },
};

const revenueBet = (id: string, createdAt: number): Bet => ({
  budgetUsd: 5,
  claim: { metric: "revenue" },
  createdAt,
  hypothesis: "a paid tier sells",
  id,
  productId: "app",
  readAt: null,
  reading: null,
  spentUsd: 0,
  state: { kind: "open" },
  target: 20,
  title: id,
  windowHours: 24,
});

const readSubscribed = () =>
  fetchRealMetrics(
    "no invoices",
    [APP],
    [revenueBet("pricing", 0)],
    [{ kind: "charge", link: SUBSCRIPTION_LINK }],
  );

const stripe = (answer: (endpoint: string) => Response) => {
  const asked: string[] = [];
  answerFetch((url: string) => {
    const endpoint = url.replace("https://api.stripe.com", "");
    asked.push(endpoint);

    return Promise.resolve(answer(endpoint));
  });

  return asked;
};

const down = () => new Response("{}", { status: 500 });

const visits = (at: readonly number[]) => {
  const asked: URLSearchParams[] = [];
  answerFetch((url: string) => {
    const query = new URL(url).searchParams;
    asked.push(query);
    const since = Date.parse(query.get("since") ?? "");
    const until = Date.parse(query.get("until") ?? "");

    const counted = at.filter(
      (t) => Number.isNaN(since) || Number.isNaN(until) || (since <= t && t <= until),
    );

    return Promise.resolve(Response.json({ data: { visitors: counted.length } }));
  });

  return asked;
};

const liveMoney = (fetchPage: Parameters<typeof sumCharges>[0]) => sumCharges(fetchPage, false);

describe("sumCharges", () => {
  it("follows the list past its first hundred", async () => {
    const asked: (string | null)[] = [];

    const revenue = await liveMoney((after) => {
      asked.push(after);

      return Promise.resolve(
        after === null
          ? { data: [charge("ch_1", 1000), charge("ch_2", 500)], has_more: true }
          : { data: [charge("ch_3", 250)], has_more: false },
      );
    });

    assert.equal(revenue?.total, 17.5);
    assert.deepEqual(asked, [null, "ch_2"]);
  });

  it("credits a product with what its tag claims, in the same read", async () => {
    const revenue = await liveMoney(() =>
      Promise.resolve({
        data: [
          charge("ch_1", 1000, { product: "app" }),
          charge("ch_2", 500, { product: "app" }),
          charge("ch_3", 250),
        ],
      }),
    );

    assert.equal(revenue?.total, 17.5);
    assert.deepEqual([...(revenue?.byProduct ?? [])], [["app", 15]]);
  });

  it("counts what was kept: not unpaid charges, not refunds", async () => {
    const revenue = await liveMoney(() =>
      Promise.resolve({
        data: [
          { ...charge("ch_1", 1000), amount_refunded: 1000 },
          { ...charge("ch_2", 1000), amount_refunded: 300 },
          { ...charge("ch_3", 900), paid: false },
        ],
      }),
    );

    assert.equal(revenue?.total, 7);
  });

  it("counts no authorization that was never captured", async () => {
    const revenue = await liveMoney(() =>
      Promise.resolve({
        data: [
          charge("ch_1", 1000, { bet: "x", product: "app" }),
          { ...charge("ch_2", 5000, { bet: "x", product: "app" }), captured: false },
        ],
      }),
    );

    assert.equal(revenue?.total, 10);
    assert.deepEqual([...(revenue?.byProduct ?? [])], [["app", 10]]);
    assert.deepEqual(
      [...(revenue?.byBet ?? [])],
      [["x", [{ cents: 1000, created: 1_700_000_000_000 }]]],
    );
  });

  it("counts what a partial capture took, not what it authorized", async () => {
    const revenue = await liveMoney(() =>
      Promise.resolve({
        data: [{ ...charge("ch_1", 5000, { bet: "x", product: "app" }), amount_captured: 1000 }],
      }),
    );

    assert.equal(revenue?.total, 10);
    assert.deepEqual(
      [...(revenue?.byBet ?? [])],
      [["x", [{ cents: 1000, created: 1_700_000_000_000 }]]],
    );
  });

  it("reads no other currency's minor units as cents", async () => {
    const revenue = await liveMoney(() =>
      Promise.resolve({
        data: [{ ...charge("ch_1", 2000, { bet: "x", product: "app" }), currency: "jpy" }],
      }),
    );

    assert.equal(revenue?.total, 0);
    assert.equal(revenue?.byProduct.size, 0);
    assert.equal(revenue?.byBet.size, 0);
  });

  it("counts a test-mode charge nowhere unless test money counts", async () => {
    const page = {
      data: [
        charge("ch_live", 1000, { bet: "x", product: "app" }),
        { ...charge("ch_test", 5000, { bet: "x", product: "app" }), livemode: false },
      ],
    };

    const live = await sumCharges(() => Promise.resolve(page), false);
    const all = await sumCharges(() => Promise.resolve(page), true);

    assert.equal(live?.total, 10);
    assert.deepEqual([...(live?.byProduct ?? [])], [["app", 10]]);
    assert.deepEqual(
      [...(live?.byBet ?? [])],
      [["x", [{ cents: 1000, created: 1_700_000_000_000 }]]],
    );
    assert.equal(all?.total, 60);
    assert.deepEqual([...(all?.byProduct ?? [])], [["app", 60]]);
    assert.equal(all?.byBet.get("x")?.length, 2);
  });

  it("reports nothing rather than half a total", async () => {
    const revenue = await liveMoney((after) =>
      Promise.resolve(
        after === null ? { data: [charge("ch_1", 1000)], has_more: true } : "rate limited",
      ),
    );

    assert.equal(revenue, null);
  });

  it("reports nothing for a page whose charges say not when they were made", async () => {
    const undated = {
      amount_captured: 1000,
      captured: true,
      currency: "usd",
      id: "ch_1",
      metadata: { bet: "x" },
      paid: true,
    };

    const revenue = await liveMoney(() => Promise.resolve({ data: [undated] }));
    assert.equal(revenue, null);
  });

  it("reports nothing when the list outruns the page cap", async () => {
    const revenue = await liveMoney(() =>
      Promise.resolve({ data: [charge("ch_1", 100)], has_more: true }),
    );

    assert.equal(revenue, null);
  });
});

describe("stripeCredential", () => {
  beforeEach(() => rmSync(secretsFile, { force: true }));

  it("reads with the founder's own key", () => {
    assert.equal(stripeCredential(), null);
    writeFileSync(secretsFile, '{"STRIPE_SECRET_KEY":"own"}');

    assert.equal(stripeCredential(), "own");
  });

  it("takes a key left blank for no key", () => {
    writeFileSync(secretsFile, '{"STRIPE_SECRET_KEY":""}');

    assert.equal(stripeCredential(), null);
    assert.ok(
      measureRefusal(revenueBet("pricing", 0), null, [])?.includes("No source reads revenue"),
    );
  });
});

describe("stripeInTestMode", () => {
  beforeEach(() => rmSync(secretsFile, { force: true }));
  afterEach(() => {
    rmSync(secretsFile, { force: true });
  });

  it("takes a test-mode key, secret or restricted, for one whose money counts for nothing", () => {
    assert.equal(stripeInTestMode(), false);
    writeFileSync(secretsFile, '{"STRIPE_SECRET_KEY":"sk_live_1"}');
    assert.equal(stripeInTestMode(), false);
    writeFileSync(secretsFile, '{"STRIPE_SECRET_KEY":"sk_test_1"}');
    assert.equal(stripeInTestMode(), true);
    assert.ok(measureRefusal(revenueBet("pricing", 0), null, [])?.includes("test mode"));
    writeFileSync(secretsFile, '{"STRIPE_SECRET_KEY":"rk_test_1"}');
    assert.equal(stripeInTestMode(), true);
  });

  it("lets a test-mode key's money count under IDLEBIZ_COUNT_TEST_MONEY=1", () => {
    writeFileSync(secretsFile, '{"STRIPE_SECRET_KEY":"sk_test_1"}');
    stubEnv("IDLEBIZ_COUNT_TEST_MONEY", "1");
    assert.equal(stripeInTestMode(), false);
  });
});

describe("fetchRealMetrics", () => {
  beforeEach(() => {
    answerFetch(() => Promise.resolve(new Response("{}", { status: 401 })));
  });
  it("reports a refused key", async () => {
    const snap = await fetchRealMetrics("rolled", [], []);

    assert.equal(snap.stripe, "refused");
    assert.equal(snap.revenue, null);
  });

  it("says nothing of Stripe when the company has no key", async () => {
    const snap = await fetchRealMetrics(null, [], []);

    assert.equal(snap.stripe, null);
  });
});

describe("fetchRealMetrics reading Stripe", () => {
  afterEach(() => {
    rmSync(secretsFile, { force: true });
    mock.timers.reset();
  });

  it("reads every Stripe answer at the pinned API version", async () => {
    const versions: (string | null)[] = [];
    answerFetch((_url: string, init: RequestInit) => {
      versions.push(new Headers(init.headers).get("Stripe-Version"));

      return Promise.resolve(Response.json({ data: [], total_count: 0 }));
    });

    await fetchRealMetrics("pinned", [], [revenueBet("pricing", 0)]);

    assert.equal(versions.length, 2);
    assert.deepEqual(new Set(versions), new Set(["2025-03-31.basil"]));
  });

  it("counts a subscription's charges, which carry no tag, by the tags on its paid invoices", async () => {
    const asked = stripe((endpoint) => {
      if (endpoint.startsWith("/v1/invoices")) {
        return Response.json({
          data: endpoint.includes("starting_after=in_1")
            ? [invoice("in_2", "pi_renewed")]
            : [invoice("in_1", "pi_first")],
          has_more: !endpoint.includes("starting_after"),
        });
      }

      return Response.json({
        data: [
          { ...charge("ch_1", 900), payment_intent: "pi_first" },
          { ...charge("ch_2", 900), payment_intent: "pi_renewed" },
          { ...charge("ch_3", 500), payment_intent: "pi_other" },
        ],
      });
    });

    const bets = [revenueBet("pricing", 0)];

    const once = await fetchRealMetrics("subscribed", [APP], bets, [
      { kind: "charge", link: PRO_LINK },
    ]);

    assert.equal(once.productRevenue.get("app"), 0);
    assert.ok(!asked.some((endpoint) => endpoint.startsWith("/v1/invoices")));

    const snap = await fetchRealMetrics("subscribed too", [APP], bets, [
      { kind: "charge", link: SUBSCRIPTION_LINK },
    ]);

    assert.equal(snap.revenue, 23);
    assert.equal(snap.productRevenue.get("app"), 18);
    assert.equal(snap.betReadings.get("pricing")?.reading, 18);
  });

  it("still counts the total while invoices are unread, but no part an untagged charge may belong to", async () => {
    let charges = [charge("ch_1", 500, { bet: "pricing", product: "app" })];

    stripe((endpoint) =>
      endpoint.startsWith("/v1/invoices")
        ? new Response("{}", { status: 500 })
        : Response.json({ data: charges }),
    );

    const tagged = await readSubscribed();
    assert.equal(tagged.stripe, "invoices-unanswered");
    assert.equal(tagged.revenue, 5);
    assert.equal(tagged.productRevenue.get("app"), 5);
    assert.equal(tagged.betReadings.get("pricing")?.reading, 5);

    charges = [...charges, charge("ch_2", 900)];
    const mixed = await readSubscribed();
    assert.equal(mixed.revenue, 14);
    assert.equal(mixed.productRevenue.get("app"), null);
    assert.equal(mixed.betReadings.get("pricing")?.reading, null);
  });

  it("reads a bet whose window closed before the untraced charge, on a key that can't read invoices", async () => {
    const closed = 1_700_000_000_000;

    stripe((endpoint) =>
      endpoint.startsWith("/v1/invoices")
        ? new Response("{}", { status: 403 })
        : Response.json({
            data: [
              charge("ch_1", 500, { bet: "pricing", product: "app" }),
              { ...charge("ch_2", 900), created: closed / 1000 + 1 },
            ],
          }),
    );

    const over: Bet = {
      ...revenueBet("pricing", 0),
      state: { kind: "measuring", until: closed },
    };

    const open = revenueBet("later", 0);

    const snap = await fetchRealMetrics(
      "rk_live_x",
      [APP],
      [over, open],
      [{ kind: "charge", link: SUBSCRIPTION_LINK }],
    );

    assert.equal(snap.stripe, "no-invoices");
    assert.equal(snap.revenue, 14);
    assert.equal(snap.betReadings.get("pricing")?.reading, 5);
    assert.equal(snap.betReadings.get("later")?.reading, null);
  });

  it("reads no users from Stripe, whose customers are not visitors", async () => {
    const asked = stripe((endpoint) =>
      endpoint.startsWith("/v1/charges")
        ? Response.json({ data: [charge("ch_1", 900)] })
        : Response.json({ data: [], total_count: 3 }),
    );

    const snap = await fetchRealMetrics("customers", [], []);

    assert.equal(snap.revenue, 9);
    assert.equal(snap.users, null);
    assert.deepEqual(
      asked.filter((endpoint) => endpoint.startsWith("/v1/customers")),
      [],
    );
  });

  it("reads a bet's money from the charges since the oldest live revenue bet opened", async () => {
    const asked = stripe((endpoint) => {
      if (endpoint.startsWith("/v1/charges?limit=100&created[gte]=")) {
        return Response.json({ data: [charge("ch_new", 700, { bet: "pricing" })] });
      }

      if (endpoint.startsWith("/v1/charges")) {
        return Response.json({ data: [charge("ch_old", 5000), charge("ch_new", 700)] });
      }

      return Response.json({ total_count: 1 });
    });

    const bets = [revenueBet("pricing", 1_700_000_000_500), revenueBet("later", 1_800_000_000_000)];

    const snap = await fetchRealMetrics("bets", [], bets);

    assert.ok(asked.includes("/v1/charges?limit=100&created[gte]=1700000000"));
    assert.equal(snap.revenue, 57);
    assert.deepEqual(
      [...snap.betReadings].map(([id, read]) => [id, read.reading]),
      [
        ["pricing", 7],
        ["later", 0],
      ],
    );
  });

  it("gives a bet no reading on a test key unless IDLEBIZ_COUNT_TEST_MONEY=1, reading again when it flips", async () => {
    const asked = stripe((endpoint) =>
      endpoint.startsWith("/v1/charges")
        ? Response.json({ data: [{ ...charge("ch_1", 700, { bet: "pricing" }), livemode: false }] })
        : Response.json({ total_count: 1 }),
    );

    const credential = "sk_test_flag";
    const bets = [revenueBet("pricing", 0)];

    const live = await fetchRealMetrics(credential, [], bets);
    const first = asked.length;
    stubEnv("IDLEBIZ_COUNT_TEST_MONEY", "1");
    const test = await fetchRealMetrics(credential, [], bets);

    assert.equal(live.revenue, 0);
    assert.equal(live.betReadings.get("pricing")?.reading, null);
    assert.deepEqual(
      asked.slice(0, first).filter((endpoint) => endpoint.includes("created[gte]")),
      [],
    );
    assert.ok(asked.slice(first).includes("/v1/charges?limit=100&created[gte]=0"));
    assert.equal(test.revenue, 7);
    assert.equal(test.betReadings.get("pricing")?.reading, 7);
  });

  it("keeps the money it read when the bets' read fails, and asks again", async () => {
    const asked = stripe((endpoint) =>
      endpoint.includes("created[gte]") ? down() : Response.json({ data: [charge("ch_1", 900)] }),
    );

    const bets = [revenueBet("pricing", 0)];

    const snap = await fetchRealMetrics("flaky", [], bets);
    const first = asked.length;
    await fetchRealMetrics("flaky", [], bets);

    assert.equal(snap.revenue, 9);
    assert.equal(snap.betReadings.get("pricing")?.reading, null);
    assert.equal(snap.stripe, "accepted");
    assert.equal(asked.length, first * 2);
  });

  it("keeps a read the key was refused", async () => {
    const asked = stripe(() => new Response("{}", { status: 403 }));
    const credential = "restricted";

    const snap = await fetchRealMetrics(credential, [], []);
    const first = asked.length;
    const again = await fetchRealMetrics(credential, [], []);

    assert.equal(snap.revenue, null);
    assert.equal(again.stripe, "refused");
    assert.equal(asked.length, first);
  });

  it("takes a Stripe that never answered as neither taking nor refusing the key", async () => {
    stripe(down);

    const snap = await fetchRealMetrics("unreachable", [], []);

    assert.equal(snap.stripe, "unanswered");
  });

  it("keeps a read, even one that came back short, until a bet moves where it starts", async () => {
    const asked = stripe((endpoint) =>
      endpoint.startsWith("/v1/charges")
        ? Response.json({ data: [charge("ch_1", 100)], has_more: true })
        : Response.json({ total_count: 3 }),
    );

    const credential = "capped";

    const snap = await fetchRealMetrics(credential, [], []);
    const first = asked.length;
    await fetchRealMetrics(credential, [], []);
    const again = asked.length;
    await fetchRealMetrics(credential, [], [revenueBet("pricing", 0)]);

    assert.equal(snap.revenue, null);
    assert.equal(again, first);
    assert.ok(asked.length > again);
  });

  it("reads again once a revenue bet's window closed after the kept read", async () => {
    mock.timers.enable({ apis: ["Date"], now: 1_000_000 });

    const asked = stripe((endpoint) =>
      endpoint.startsWith("/v1/charges")
        ? Response.json({ data: [{ ...charge("ch_1", 700, { bet: "pricing" }), created: 900 }] })
        : Response.json({ total_count: 1 }),
    );

    const credential = "closing";

    const closing: Bet = {
      ...revenueBet("pricing", 0),
      state: { kind: "measuring", until: 1_060_000 },
    };

    await fetchRealMetrics(credential, [], [closing]);
    const first = asked.length;
    mock.timers.setTime(1_030_000);
    const kept = await fetchRealMetrics(credential, [], [closing]);
    const beforeClose = asked.length;
    mock.timers.setTime(1_090_000);
    const fresh = await fetchRealMetrics(credential, [], [closing]);

    assert.equal(beforeClose, first);
    assert.deepEqual(kept.betReadings.get("pricing"), { at: 1_000_000, reading: 7 });
    assert.equal(asked.length, first * 2);
    assert.deepEqual(fresh.betReadings.get("pricing"), { at: 1_090_000, reading: 7 });
  });

  it("judges a window that closed while the app slept on the money made inside it", async () => {
    const closes = 1_700_000_000_000;
    mock.timers.enable({ apis: ["Date"], now: closes + 6 * 3_600_000 });
    stripe((endpoint) =>
      endpoint.startsWith("/v1/charges")
        ? Response.json({
            data: [
              { ...charge("ch_in", 1800, { bet: "pricing" }), created: closes / 1000 - 60 },
              { ...charge("ch_late", 500, { bet: "pricing" }), created: closes / 1000 + 60 },
              { ...charge("ch_open", 500, { bet: "later" }), created: closes / 1000 + 60 },
            ],
          })
        : Response.json({ total_count: 1 }),
    );

    const asleep: Bet = {
      ...revenueBet("pricing", 0),
      readAt: closes - 3_600_000,
      reading: 15,
      state: { kind: "measuring", until: closes },
    };

    const snap = await fetchRealMetrics("slept", [], [asleep, revenueBet("later", 0)]);
    const read = snap.betReadings.get("pricing");

    assert.deepEqual(read, { at: Date.now(), reading: 18 });
    assert.equal(snap.betReadings.get("later")?.reading, 5);
    assert.partialDeepStrictEqual(
      judge(
        { ...asleep, readAt: read?.at ?? null, reading: read?.reading ?? null },
        Date.now(),
        null,
      ),
      { kind: "killed", moved: 18 },
    );
  });

  it("closes a window a test key read as unmeasured, never as a loss", async () => {
    const closes = 1_700_000_000_000;
    mock.timers.enable({ apis: ["Date"], now: closes + 2 * 24 * 3_600_000 });
    stripe((endpoint) =>
      endpoint.startsWith("/v1/charges")
        ? Response.json({ data: [{ ...charge("ch_1", 700, { bet: "pricing" }), livemode: false }] })
        : Response.json({ total_count: 1 }),
    );
    const held: Bet = { ...revenueBet("pricing", 0), state: { kind: "measuring", until: closes } };

    const snap = await fetchRealMetrics("sk_test_held", [], [held]);

    assert.equal(snap.betReadings.get("pricing")?.reading, null);
    assert.partialDeepStrictEqual(judge(held, Date.now(), 0), {
      kind: "killed",
      moved: null,
      reason: "Stripe or Whop never reported its revenue",
    });
  });
});

describe("fetchRealMetrics reading Vercel", () => {
  const HOUR = 3_600_000;
  const opened = Date.UTC(2026, 8, 21, 12);
  const closes = opened + 15 * HOUR;
  const woke = closes + 6 * HOUR;

  const app: Product = {
    createdAt: 0,
    description: "An app.",
    id: "app",
    lastShipAt: null,
    name: "App",
    revenueUsd: null,
    ships: 0,
    users: null,
    vercel: { projectId: "prj_app", projectName: "app", teamId: null },
    workspaceDir: root,
  };

  const usersBet = (id: string, state: Bet["state"]): Bet => ({
    ...revenueBet(id, opened),
    claim: { landingPath: `/b/${id}`, metric: "users" },
    state,
    target: 50,
  });

  beforeEach(() => writeFileSync(secretsFile, '{"VERCEL/app":"token","VERCEL/shop":"token"}'));
  afterEach(() => {
    rmSync(secretsFile, { force: true });
    mock.timers.reset();
  });

  it("adds up the company's visitors only once every bound product answered", async () => {
    const shop: Product = {
      ...app,
      id: "shop",
      vercel: { projectId: "prj_shop", projectName: "shop", teamId: null },
    };

    answerFetch((url: string) => {
      const project = new URL(url).searchParams.get("projectId");

      return Promise.resolve(
        project === "prj_shop" ? down() : Response.json({ data: { visitors: 400 } }),
      );
    });

    const snap = await fetchRealMetrics(null, [app, shop], []);

    assert.equal(snap.productUsers.get("app"), 400);
    assert.equal(snap.productUsers.get("shop"), null);
    assert.equal(snap.users, null);
  });

  it("adds up the visitors of every bound product", async () => {
    const shop: Product = {
      ...app,
      id: "shop",
      vercel: { projectId: "prj_shop", projectName: "shop", teamId: null },
    };

    visits([1, 2]);

    const snap = await fetchRealMetrics(
      null,
      [app, shop, { ...app, id: "draft", vercel: null }],
      [],
    );

    assert.equal(snap.users, 4);
  });

  it("asks for a measuring bet's visitors only up to its window's close", async () => {
    mock.timers.enable({ apis: ["Date"], now: woke });
    const asked = visits([]);

    await fetchRealMetrics(
      null,
      [app],
      [
        usersBet("launch", { kind: "measuring", until: closes }),
        usersBet("promo", { kind: "open" }),
      ],
    );

    const until = (landing: string) =>
      asked.find((query) => query.get("filter")?.includes(landing))?.get("until");

    assert.equal(until("/b/launch"), new Date(closes).toISOString());
    assert.equal(until("/b/promo"), new Date(woke).toISOString());
  });

  it("judges a window that closed while the app slept on the visits inside it", async () => {
    const lastRead = closes - 4 * HOUR;
    mock.timers.enable({ apis: ["Date"], now: woke });
    visits([
      ...Array.from({ length: 45 }, () => lastRead - HOUR),
      ...Array.from({ length: 3 }, () => closes - HOUR),
      ...Array.from({ length: 6 }, () => closes + HOUR),
    ]);

    const asleep: Bet = {
      ...usersBet("launch", { kind: "measuring", until: closes }),
      readAt: lastRead,
      reading: 45,
    };

    const snap = await fetchRealMetrics(null, [app], [asleep]);
    const read = snap.betReadings.get("launch");

    assert.deepEqual(read, { at: woke, reading: 48 });
    assert.partialDeepStrictEqual(
      judge({ ...asleep, readAt: read?.at ?? null, reading: read?.reading ?? null }, woke, null),
      { kind: "killed", moved: 48 },
    );
  });
});
