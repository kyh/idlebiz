import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_POLICY,
  KILL_GRACE_MS,
  allocate,
  claimsCollide,
  dream,
  hasRoomFor,
  holdsItsPath,
  judge,
  namedPathRefusal,
  productHasRoom,
} from "./bets.ts";
import type { Bet, BetState, FounderWait } from "./bets.ts";

const HOUR = 3_600_000;

const bet = (patch: Partial<Bet> = {}): Bet => ({
  budgetUsd: 5,
  claim: { landingPath: "/b/bet", metric: "users" },
  createdAt: 0,
  hypothesis: "a launch post brings visitors",
  id: "bet",
  productId: "app",
  readAt: null,
  reading: null,
  spentUsd: 0,
  state: { kind: "open" },
  target: 50,
  title: "Launch post",
  windowHours: 24,
  ...patch,
});

const verdict = (moved: number, closedAt: number): BetState =>
  moved >= 50
    ? { closedAt, kind: "won", moved }
    : { closedAt, kind: "killed", moved, reason: "short" };

const closed = (id: string, productId: string, at: number, moved: number, spentUsd = 1) =>
  bet({ createdAt: at, id, productId, spentUsd, state: verdict(moved, at + HOUR) });

const sold = (id: string, productId: string, at: number, kept: number, spentUsd = 1) => ({
  ...closed(id, productId, at, kept, spentUsd),
  claim: { metric: "revenue" } as const,
});

const unread = (id: string, productId: string, at: number) =>
  bet({
    createdAt: at,
    id,
    productId,
    spentUsd: 1,
    state: { closedAt: at + HOUR, kind: "killed", moved: null, reason: "never read" },
  });

const ledger = (bets: Bet[], products = ["app", "site"]) => ({
  bets,
  busy: new Map<string, number>(),
  products,
  proposalIdle: false,
  proposalPending: false,
  quietSince: new Map<string, number>(),
  runCostUsd: 1,
  waits: [] as const satisfies FounderWait[],
});

const measuring: BetState = { kind: "measuring", until: 10 };
const CLOSES_AGAIN = 10 + 24 * HOUR;
const ASKING_ALL_ALONG = 0;

describe("judge", () => {
  it("leaves an open bet alone while it has budget and no result", () => {
    assert.deepEqual(judge(bet({ reading: 20 }), 0, ASKING_ALL_ALONG), { kind: "open" });
  });

  it("wins the moment what it claims reaches the target", () => {
    assert.deepEqual(judge(bet({ reading: 50 }), 7, ASKING_ALL_ALONG), {
      closedAt: 7,
      kind: "won",
      moved: 50,
    });
  });

  it("does not start the clock just because the budget is spent", () => {
    assert.deepEqual(judge(bet({ reading: 20, spentUsd: 5 }), 0, ASKING_ALL_ALONG), {
      kind: "open",
    });
  });

  it("kills a bet whose window closed short", () => {
    assert.partialDeepStrictEqual(
      judge(bet({ readAt: 10, reading: 20, state: measuring }), 10, null),
      {
        kind: "killed",
        moved: 20,
        reason: "it brought 20 of 50 users",
      },
    );
  });

  it("kills nothing on a reading taken before its window closed", () => {
    const stale = bet({ readAt: 9, reading: 20, state: measuring });
    assert.equal(judge(stale, 10, ASKING_ALL_ALONG), measuring);
    assert.equal(judge(stale, CLOSES_AGAIN - 1, ASKING_ALL_ALONG), measuring);
  });

  it("wins on the first reading after the window closed, if it reached the target", () => {
    assert.deepEqual(judge(bet({ readAt: 12, reading: 50, state: measuring }), 13, null), {
      closedAt: 13,
      kind: "won",
      moved: 50,
    });
  });

  it("kills on the last reading once a second window passed without a fresh one, naming the source", () => {
    assert.partialDeepStrictEqual(
      judge(bet({ readAt: 9, reading: 20, state: measuring }), CLOSES_AGAIN, ASKING_ALL_ALONG),
      {
        kind: "killed",
        moved: 20,
        reason: "Vercel sent no reading in the 24h after its window closed",
      },
    );
  });

  it("waits two weeks at most on a source that went quiet, however long the window was", () => {
    const TWO_WEEKS = 14 * 24 * HOUR;
    const long = bet({ readAt: 9, reading: 20, state: measuring, windowHours: 60 * 24 });
    const { until } = measuring;
    assert.equal(judge(long, until + TWO_WEEKS - 1, ASKING_ALL_ALONG), measuring);
    assert.partialDeepStrictEqual(judge(long, until + TWO_WEEKS, ASKING_ALL_ALONG), {
      kind: "killed",
      reason: "Vercel sent no reading in the 336h after its window closed",
    });
  });

  it("calls a source dead only once the pulse has asked it through the grace", () => {
    const stale = bet({ readAt: 9, reading: 20, state: measuring });
    const wokeAt = CLOSES_AGAIN + 5 * HOUR;
    assert.equal(judge(stale, wokeAt, null), measuring);
    assert.equal(judge(stale, wokeAt, wokeAt), measuring);
    assert.equal(judge(stale, wokeAt + KILL_GRACE_MS - 1, wokeAt), measuring);
    assert.partialDeepStrictEqual(judge(stale, wokeAt + KILL_GRACE_MS, wokeAt), { kind: "killed" });
  });

  it("kills a bet nothing could ever measure, naming the source that never answered", () => {
    const visits = bet({ state: measuring });
    const money = bet({ claim: { metric: "revenue" }, state: measuring });
    assert.equal(judge(visits, CLOSES_AGAIN - 1, ASKING_ALL_ALONG), measuring);
    assert.partialDeepStrictEqual(judge(visits, CLOSES_AGAIN, ASKING_ALL_ALONG), {
      kind: "killed",
      moved: null,
      reason: "Vercel never reported its users",
    });
    assert.partialDeepStrictEqual(judge(money, CLOSES_AGAIN, ASKING_ALL_ALONG), {
      moved: null,
      reason: "Stripe or Whop never reported its revenue",
    });
  });

  it("never reopens a verdict", () => {
    const won: BetState = { closedAt: 1, kind: "won", moved: 50 };
    assert.equal(judge(bet({ state: won }), 99, ASKING_ALL_ALONG), won);
  });
});

const landing = (id: string, landingPath: string, productId = "app") =>
  bet({ claim: { landingPath, metric: "users" }, id, productId });

describe("claimsCollide", () => {
  it("lets bets with paths of their own run side by side", () => {
    assert.equal(claimsCollide(landing("a", "/b/a"), landing("b", "/b/ab")), false);
  });

  it("refuses a path another bet already covers, from above or below", () => {
    assert.equal(claimsCollide(landing("a", "/guides"), landing("b", "/guides/late-fees")), true);
    assert.equal(claimsCollide(landing("a", "/guides/late-fees/"), landing("b", "/guides")), true);
    assert.equal(claimsCollide(landing("a", "/"), landing("b", "/b/b")), true);
  });

  it("never collides across products, or over money, which is tagged per bet", () => {
    assert.equal(claimsCollide(landing("a", "/"), landing("b", "/", "site")), false);
    const revenue = bet({ claim: { metric: "revenue" }, id: "r" });
    assert.equal(claimsCollide(revenue, bet({ claim: { metric: "revenue" }, id: "r2" })), false);
    assert.equal(claimsCollide(revenue, landing("a", "/")), false);
  });
});

describe("namedPathRefusal", () => {
  it("refuses the whole site and every /b/ path, which get visitors no new bet brought", () => {
    for (const path of ["/", "//", "/b", "/b/", "/b/launch", "/b/launch/deep"]) {
      assert.ok(namedPathRefusal(path)?.includes(`${path} would count visitors`));
    }
  });

  it("lets a bet name a section of its own", () => {
    assert.equal(namedPathRefusal("/guides"), null);
    assert.equal(namedPathRefusal("/blog"), null);
  });
});

describe("holdsItsPath", () => {
  const killed: BetState = { closedAt: 1, kind: "killed", moved: 0, reason: "dud" };

  it("holds every live bet's path, and a section a closed bet named", () => {
    assert.equal(holdsItsPath(landing("a", "/b/a")), true);
    assert.equal(holdsItsPath({ ...landing("a", "/guides"), state: killed }), true);
  });

  it("frees a closed bet's /b/ path, and a revenue bet's", () => {
    assert.equal(holdsItsPath({ ...landing("a", "/b/a"), state: killed }), false);
    assert.equal(holdsItsPath(bet({ claim: { metric: "revenue" }, state: killed })), false);
  });
});

describe("hasRoomFor", () => {
  it("counts runs in flight against the budget before they bill", () => {
    const halfSpent = bet({ budgetUsd: 3, spentUsd: 1.5 });
    assert.equal(hasRoomFor(halfSpent, 1, 1), true);
    assert.equal(hasRoomFor(halfSpent, 2, 1), false);
    assert.equal(hasRoomFor(halfSpent, 2, 0), true);
  });

  it("has none once the budget is spent, or the bet has stopped taking work", () => {
    assert.equal(hasRoomFor(bet({ spentUsd: 5 }), 0, 1), false);
    assert.equal(hasRoomFor(bet({ state: measuring }), 0, 1), false);
    assert.equal(hasRoomFor(bet({ state: verdict(60, 1) }), 0, 1), false);
  });
});

const step = (askedAt: number): FounderWait => ({ askedAt, betId: "bet", step: true });

describe("allocate", () => {
  it("sends work to the product whose bets have paid", () => {
    const pick = allocate(
      ledger([
        closed("a", "app", 0, 100),
        closed("b", "site", 0, 0),
        bet({ id: "app-next", productId: "app" }),
        bet({ id: "site-next", productId: "site" }),
      ]),
      { explore: 0 },
    );

    assert.deepEqual(pick, { betId: "app-next", kind: "work" });
  });

  it("spreads idle hands across bets", () => {
    const pick = allocate(
      {
        ...ledger([bet({ id: "one" }), bet({ id: "two" })], ["app"]),
        busy: new Map([["one", 2]]),
      },
      DEFAULT_POLICY,
    );

    assert.deepEqual(pick, { betId: "two", kind: "work" });
  });

  it("counts runs in flight against the budget before they bill", () => {
    const pick = allocate(
      { ...ledger([bet({ budgetUsd: 2, id: "tight" })], ["app"]), busy: new Map([["tight", 2]]) },
      DEFAULT_POLICY,
    );

    assert.equal(pick.kind, "propose");
  });

  const question: FounderWait = { askedAt: 5, betId: "bet", step: false };

  for (const [what, waits, quietAt, kind] of [
    ["sends nobody to a bet whose question waits on the founder", [question], null, "propose"],
    ["works on beside a step only the founder can take", [step(5)], null, "work"],
    ["stops once a run since that step asked for nothing", [step(5)], 6, "propose"],
    ["goes on once a later run asked for another step", [step(5), step(9)], 6, "work"],
    ["stops when a question waits beside the step", [step(5), question], null, "propose"],
    ["stops at three steps waiting", [step(5), step(6), step(7)], null, "propose"],
  ] satisfies [string, FounderWait[], number | null, string][]) {
    it(what, () => {
      const quietSince = new Map(quietAt === null ? [] : [["bet", quietAt]]);
      const pick = allocate({ ...ledger([bet()], ["app"]), quietSince, waits }, DEFAULT_POLICY);
      assert.equal(pick.kind, kind);
    });
  }

  it("sends one run at a time to a bet whose step waits on the founder", () => {
    const busy = { ...ledger([bet()], ["app"]), busy: new Map([["bet", 1]]), waits: [step(5)] };
    assert.equal(allocate(busy, DEFAULT_POLICY).kind, "propose");
  });

  it("has the lead settle a spent-out bet before opening another", () => {
    assert.deepEqual(allocate(ledger([bet({ id: "dry", spentUsd: 5 })], ["app"]), DEFAULT_POLICY), {
      betId: "dry",
      kind: "settle",
    });
  });

  it("does not ask a lead already waiting on the founder to open another", () => {
    assert.deepEqual(allocate({ ...ledger([]), proposalPending: true }, DEFAULT_POLICY), {
      kind: "wait",
    });
  });

  it("does not ask a lead whose last proposal came to nothing to open another", () => {
    assert.deepEqual(allocate({ ...ledger([]), proposalIdle: true }, DEFAULT_POLICY), {
      kind: "wait",
    });
  });

  it("leaves a spent-out bet alone while its settle run is in flight or blocked", () => {
    const dry = [bet({ id: "dry", spentUsd: 5 })];
    const settling = { ...ledger(dry, ["app"]), busy: new Map([["dry", 1]]) };
    const blocked = { ...ledger(dry, ["app"]), waits: [{ askedAt: 5, betId: "dry", step: true }] };
    assert.notEqual(allocate(settling, DEFAULT_POLICY).kind, "settle");
    assert.notEqual(allocate(blocked, DEFAULT_POLICY).kind, "settle");
  });

  it("ignores bets on a killed product", () => {
    assert.equal(allocate(ledger([bet({ productId: "gone" })]), DEFAULT_POLICY).kind, "propose");
  });

  it("asks for new ground after a run of losses", () => {
    const losses = [0, 1, 2].map((i) => closed(`l${i}`, "app", i * HOUR, 0));
    assert.partialDeepStrictEqual(allocate(ledger(losses), DEFAULT_POLICY), {
      kind: "propose",
      widen: true,
    });
  });

  it("counts no bet a source never read toward a run of losses", () => {
    const losses = [
      closed("l0", "app", 0, 0),
      closed("l1", "app", HOUR, 0),
      unread("u", "app", 2 * HOUR),
    ];

    assert.partialDeepStrictEqual(allocate(ledger(losses), DEFAULT_POLICY), {
      kind: "propose",
      widen: false,
    });
  });

  it("scores a product only by what its bets were read to bring", () => {
    const pick = allocate(
      ledger([
        closed("a", "app", 0, 100),
        unread("u1", "app", 0),
        unread("u2", "app", 0),
        closed("s", "site", 0, 50),
        bet({ id: "app-next", productId: "app" }),
        bet({ id: "site-next", productId: "site" }),
      ]),
      { explore: 0 },
    );

    assert.deepEqual(pick, { betId: "app-next", kind: "work" });
  });

  it("proposes on the best proven product otherwise", () => {
    assert.deepEqual(allocate(ledger([sold("a", "site", 0, 100)]), { explore: 0 }), {
      charge: false,
      kind: "propose",
      newProduct: true,
      productId: "site",
      widen: false,
    });
  });

  const next = [
    bet({ id: "app-next", productId: "app" }),
    bet({ id: "site-next", productId: "site" }),
  ];

  for (const [what, app, site] of [
    ["money that covered its cost over visitors", sold("a", "app", 0, 5, 5), 5000],
    ["money short of its target over visitors past theirs", sold("a", "app", 0, 40), 500],
  ] as const) {
    it(`scores ${what}`, () => {
      const pick = allocate(ledger([app, closed("s", "site", 0, site), ...next]), { explore: 0 });
      assert.deepEqual(pick, { betId: "app-next", kind: "work" });
    });
  }

  it("scores money by what it cost to bring in, not by the target its lead chose", () => {
    const cheap = sold("a", "app", 0, 60, 2);
    const lowBar = { ...sold("s", "site", 0, 60, 90), target: 5 };
    const pick = allocate(ledger([lowBar, cheap, ...next]), { explore: 0 });
    assert.deepEqual(pick, { betId: "app-next", kind: "work" });
  });

  it("has a product that won visitors ask for money next, once per win", () => {
    const won = closed("a", "app", 0, 100);

    const chargeAfter = (...bets: Bet[]) => {
      const pick = allocate(ledger([won, ...bets], ["app"]), DEFAULT_POLICY);

      return pick.kind === "propose" ? pick.charge : null;
    };

    assert.equal(chargeAfter(), true);
    assert.equal(chargeAfter(bet({ claim: { metric: "revenue" }, state: measuring })), false);
    assert.equal(chargeAfter(sold("r", "app", 2 * HOUR, 0)), false);
    assert.equal(
      chargeAfter(sold("r", "app", 2 * HOUR, 0), closed("b", "app", 4 * HOUR, 100)),
      true,
    );
  });

  it("asks no charge of a product whose visitors never came", () => {
    assert.partialDeepStrictEqual(
      allocate(ledger([closed("a", "app", 0, 10)], ["app"]), DEFAULT_POLICY),
      { charge: false },
    );
  });

  it("asks for a new product when the only one carries all the live bets it can", () => {
    const full = ["one", "two", "three"].map((id) => bet({ id, state: measuring }));
    assert.deepEqual(allocate(ledger(full, ["app"]), DEFAULT_POLICY), {
      charge: false,
      kind: "propose",
      newProduct: true,
      productId: null,
      widen: true,
    });
  });

  it("asks for new ground on a product it has, never a new one, once the portfolio is full", () => {
    const products = ["app", "b", "c", "d", "e"];
    const losses = [0, 1, 2].map((i) => closed(`l${i}`, "app", i * HOUR, 0));
    assert.deepEqual(allocate(ledger(losses, products), DEFAULT_POLICY), {
      charge: false,
      kind: "propose",
      newProduct: false,
      productId: "b",
      widen: true,
    });
  });

  it("counts only live bets against a product's room", () => {
    const live = ["one", "two"].map((id) => bet({ id, state: measuring }));
    assert.equal(productHasRoom([...live, closed("done", "app", 0, 0)], "app"), true);
    assert.equal(productHasRoom([...live, bet({ id: "three", state: measuring })], "app"), false);
    assert.equal(productHasRoom([...live, bet({ id: "three", state: measuring })], "site"), true);
  });

  it("waits when the portfolio is full and every product carries all it can", () => {
    const products = ["a", "b", "c", "d", "e"];

    const full = products.flatMap((productId) =>
      ["one", "two", "three"].map((n) =>
        bet({ id: `${productId}-${n}`, productId, state: measuring }),
      ),
    );

    assert.deepEqual(allocate(ledger(full, products), DEFAULT_POLICY), { kind: "wait" });
  });
});

describe("dream", () => {
  it("keeps the incumbent on thin history", () => {
    assert.equal(dream(DEFAULT_POLICY, [closed("a", "app", 0, 100)]), DEFAULT_POLICY);
  });

  it("never swaps to a policy that replays worse", () => {
    const history = Array.from({ length: 10 }, (_, i) =>
      closed(`b${i}`, i % 2 === 0 ? "app" : "site", i * (HOUR / 2), i % 2 === 0 ? 100 : 0),
    );

    const next = dream(DEFAULT_POLICY, history);
    assert.ok(next.explore <= DEFAULT_POLICY.explore);
  });

  const early = ["e0", "e1", "e2", "e3"].map((id, i) => sold(id, "app", i * HOUR, 1));

  const late = ["app", "app", "app", "site", "site", "site"].map((productId, i) =>
    bet({
      claim: { metric: "revenue" },
      createdAt: 10 * HOUR + i,
      id: `l${i}`,
      productId,
      spentUsd: 1,
      state: verdict(productId === "site" ? 100 : 10, 20 * HOUR),
    }),
  );

  it("swaps to an explore weight that replays better", () => {
    assert.deepEqual(dream(DEFAULT_POLICY, [...early, ...late]), { explore: 2 });
  });

  it("counts no bet a source never read toward the history it needs", () => {
    const unreadApp = late.map((b) =>
      b.productId === "app" ? unread(b.id, "app", b.createdAt) : b,
    );

    assert.deepEqual(dream(DEFAULT_POLICY, [...early, ...unreadApp]), { explore: 1 });
  });

  it("leaves a bet no source ever read out of the replay", () => {
    assert.deepEqual(
      dream(DEFAULT_POLICY, [unread("u", "site", 10 * HOUR - 1), ...early, ...late]),
      {
        explore: 2,
      },
    );
  });

  it("a free win cannot pick the policy", () => {
    const history: [productId: string, closesAtHour: number, moved: number][] = [
      ["site", 2, 0],
      ["site", 4, 100],
      ["site", 4, 0],
      ["app", 6, 100],
      ["site", 6, 0],
      ["site", 7, 0],
      ["app", 7, 100],
      ["site", 8, 0],
    ];

    const withB1At = (spentUsd: number) =>
      history.map(([productId, closesAtHour, moved], i) =>
        bet({
          createdAt: i * HOUR,
          id: `b${i}`,
          productId,
          spentUsd: i === 1 ? spentUsd : 2,
          state: verdict(moved, closesAtHour * HOUR),
        }),
      );

    assert.deepEqual(dream(DEFAULT_POLICY, withB1At(0)), dream(DEFAULT_POLICY, withB1At(1)));
  });
});
