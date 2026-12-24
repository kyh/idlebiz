import { writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Bet } from "@repo/domain/bets";
import type { JsonValue } from "@repo/domain/json";
import { restoreEnv, stubEnv } from "@repo/test-support/env";
import { retireProduct } from "../company/actions.ts";
import { wakeForEvents } from "../company/events.ts";
import { fetchRealMetrics, measureRefusal } from "../company/metrics.ts";
import * as store from "../store/store.ts";
import type { ChargeLink } from "../stripe/link-record.ts";
import { switchOffBeforeReset } from "../stripe/reset-links.ts";
import { switchOffRetiredLinks } from "../stripe/retired-links.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";
import { foundAcme, freshSave } from "../test-support/save.ts";
import { answerText, revenueBet, runAs } from "../test-support/tools.ts";
import { GUIDE_OFFER, connectWhop } from "../test-support/whop.ts";
import type { WhopOffer } from "../whop/offer-record.ts";
import { owedSubscribers } from "./subscribers.ts";
import { CHECKOUTS_READ_MS } from "./intake.ts";
import { pumpOrders } from "./pump.ts";

interceptNetwork();

const root = freshSave();

afterEach(restoreEnv);

const NOW = Date.parse("2026-12-22T12:00:00.000Z");
const PERIOD_END = "2027-01-20T00:00:00.000Z";

interface Paid {
  id: string;
  membership: string;
  at?: string;
  refunded?: string;
}

const listed = (data: JsonValue[]) =>
  Response.json({ data, page_info: { end_cursor: null, has_next_page: false } });

const failed = (status: number) =>
  Response.json({ error: { message: "Whop says no" } }, { status });

const fakeWhop = (payments: Paid[]) => {
  const world = {
    cancelAnswer: 200,
    cancelled: new Array<string>(),
    closeAnswer: 200,
    closed: new Array<string>(),
    listAnswer: 200,
    memberships: new Array<string>(),
    payments,
    readAnswer: 200,
    reads: 0,
  };

  const standing = (id: string) => ({
    cancel_at_period_end: world.cancelled.includes(id),
    current_period_end: PERIOD_END,
    id,
    status: "active",
  });

  answerFetch((url, init) => {
    const { hostname, pathname } = new URL(url);
    const id = pathname.split("/").at(-1) ?? "";
    assert.ok(hostname.endsWith("api.whop.com"));

    if (init.method === "PATCH" && pathname.includes("/variants/")) {
      if (world.closeAnswer !== 200) {
        return failed(world.closeAnswer);
      }

      world.closed.push(id);

      return Response.json({ stock: 0, unlimited_stock: false });
    }

    if (init.method === "PATCH" && pathname.includes("/memberships/")) {
      if (world.cancelAnswer !== 200) {
        return failed(world.cancelAnswer);
      }

      world.cancelled.push(id);

      return Response.json({
        cancel_at_period_end: true,
        current_period_end: PERIOD_END,
        id,
        status: "active",
      });
    }

    if (pathname.endsWith("/memberships")) {
      return world.listAnswer === 200
        ? listed(world.memberships.map(standing))
        : failed(world.listAnswer);
    }

    if (pathname.includes("/memberships/")) {
      return world.memberships.includes(id) ? Response.json(standing(id)) : failed(404);
    }

    world.reads += 1;

    return world.readAnswer === 200
      ? listed(
          world.payments.map(
            ({ at = "2026-12-21T00:00:00.000Z", id: pay, membership, refunded }) => ({
              created_at: at,
              customer_email: "ada@example.com",
              id: pay,
              membership_id: membership,
              paid_at: at,
              refunded_amount:
                refunded === undefined ? null : { amount: refunded, currency: "usd" },
              tax: null,
              total: { amount: "19.00", currency: "usd" },
            }),
          ),
        )
      : failed(world.readAnswer);
  });

  return world;
};

const openShop = (over: Partial<WhopOffer> = {}) => {
  foundAcme();
  connectWhop(root);
  store.recordWhopOffer({ ...GUIDE_OFFER, ...over });
};

const cardTitles = () => store.listOpenTasks().map(({ title }) => title);

const refusal = (bet: Bet) => measureRefusal(bet, null, store.paymentLinks());

const wokenFor = () => {
  const kinds: string[] = [];
  wakeForEvents(NOW, (events) => kinds.push(...events.map(({ kind }) => kind)));

  return kinds;
};

describe("a sale on Whop", () => {
  it("is one order for its buyer, owes them nothing and wakes the lead", async () => {
    openShop();
    fakeWhop([{ id: "pay_1", membership: "mem_1" }]);
    await pumpOrders(NOW, "read");
    await pumpOrders(NOW, "read");

    const orders = store.listOrders();
    assert.equal(orders.length, 1);
    assert.partialDeepStrictEqual(orders[0], {
      collectedCents: 1900,
      email: "ada@example.com",
      kind: "whop",
      sessionId: "pay_1",
    });
    assert.deepEqual(cardTitles(), []);
    assert.deepEqual(wokenFor(), ["sale"]);
  });

  it("shows in read_orders as delivered by Whop", async () => {
    const { ctx } = runAs("priya");
    connectWhop(root);
    store.recordWhopOffer(GUIDE_OFFER);
    fakeWhop([{ id: "pay_1", membership: "mem_1" }]);
    await pumpOrders(NOW, "read");

    const answer = await answerText(ctx, "read_orders", { product: "acme" });
    assert.ok(answer.includes("The guide · paid $19.00 · Whop gave them access and mailed them"));
  });

  it("makes no second buyer of a renewal", async () => {
    openShop({ every: "month" });
    const world = fakeWhop([{ id: "pay_2", membership: "mem_1" }]);
    world.payments.push({ at: "2026-11-21T00:00:00.000Z", id: "pay_1", membership: "mem_1" });
    world.memberships.push("mem_1");
    await pumpOrders(NOW, "read");

    assert.deepEqual(
      store.listOrders().map(({ sessionId }) => sessionId),
      ["pay_1"],
    );
    assert.deepEqual(await owedSubscribers("acme", NOW), { count: 1, kind: "read" });
  });

  it("counts who still pays by asking Whop, and never guesses while it does not answer", async () => {
    openShop({ every: "month" });
    const world = fakeWhop([]);
    world.memberships.push("mem_new", "mem_newer");
    assert.deepEqual(await owedSubscribers("acme", NOW), { count: 2, kind: "read" });

    world.listAnswer = 500;
    const { kind } = await owedSubscribers("acme", NOW);
    assert.equal(kind, "unread");
  });

  it("in the sandbox tells the room nobody paid, and wakes no one", async () => {
    stubEnv("IDLEBIZ_WHOP_SANDBOX", "1");
    openShop({ livemode: false });
    fakeWhop([{ id: "pay_1", membership: "mem_1" }]);
    await pumpOrders(NOW, "read");

    assert.equal(store.listOrders()[0]?.livemode, false);
    assert.deepEqual(wokenFor(), []);
    assert.ok(store.recentTeamMessages(5).some(({ text }) => text.includes("nobody paid")));
  });
});

const STRIPE_LINK: ChargeLink = {
  betId: null,
  cents: 500,
  createdAt: 1,
  delivery: null,
  id: "plink_memo",
  livemode: true,
  name: "Memo",
  productId: "acme",
  state: { kind: "selling" },
  url: "https://buy.stripe.com/memo",
};

const readMoney = () =>
  fetchRealMetrics(null, store.listProducts(), store.listBets(), store.paymentLinks());

describe("the money from Whop", () => {
  it("counts for the company, the product and the bet, less refunds", async () => {
    foundAcme();
    connectWhop(root);
    const bet = revenueBet();
    store.recordWhopOffer({ ...GUIDE_OFFER, betId: bet.id });
    const later = new Date(Date.now() + 60_000).toISOString();
    fakeWhop([
      { at: later, id: "pay_1", membership: "mem_1" },
      { at: later, id: "pay_2", membership: "mem_2", refunded: "9.00" },
    ]);

    const snap = await readMoney();
    assert.equal(snap.revenue, 29);
    assert.equal(snap.productRevenue.get("acme"), 29);
    assert.equal(snap.betReadings.get(bet.id)?.reading, 29);
    assert.equal(refusal(bet), null);
  });

  it("starts no bet's clock on a key for someone who does not sell for it", () => {
    foundAcme();
    const viaStripe = revenueBet();
    const viaWhop = revenueBet();
    const unsold = revenueBet();
    store.recordChargeLink({ ...STRIPE_LINK, betId: viaStripe.id });
    store.recordWhopOffer({ ...GUIDE_OFFER, betId: viaWhop.id });

    connectWhop(root);
    assert.ok(refusal(viaStripe)?.includes('request_integration "stripe"'));
    assert.equal(refusal(viaWhop), null);
    assert.equal(refusal(unsold), null);

    writeFileSync(
      path.join(root, "vault.json"),
      JSON.stringify({ STRIPE_SECRET_KEY: "sk_live_founder1234" }),
    );

    assert.equal(refusal(viaStripe), null);
    assert.ok(refusal(viaWhop)?.includes('request_integration "whop"'));
    assert.equal(refusal(unsold), null);
  });

  it("holds up no bet that sells only through Stripe while Whop does not answer", async () => {
    foundAcme();
    connectWhop(root);
    const viaStripe = revenueBet();
    const viaWhop = revenueBet();
    store.recordChargeLink({ ...STRIPE_LINK, betId: viaStripe.id });
    store.recordWhopOffer({ ...GUIDE_OFFER, betId: viaWhop.id, id: "plan_silent" });
    answerFetch((url) =>
      url.startsWith("https://api.stripe.com/")
        ? Response.json({ data: [], has_more: false })
        : failed(500),
    );

    const snap = await fetchRealMetrics(
      "sk_live_founder",
      store.listProducts(),
      store.listBets(),
      store.paymentLinks(),
    );

    assert.equal(snap.betReadings.get(viaStripe.id)?.reading, 0);
    assert.equal(snap.betReadings.get(viaWhop.id)?.reading, null);
    assert.equal(snap.revenue, null);
  });

  it("is unknown, never zero, while Whop does not answer", async () => {
    openShop({ id: "plan_down" });
    const world = fakeWhop([]);
    world.readAnswer = 500;

    const { revenue } = await readMoney();
    assert.equal(revenue, null);
  });

  it("is read at most once in ten minutes", async () => {
    openShop({ id: "plan_cached" });
    const world = fakeWhop([{ id: "pay_1", membership: "mem_1" }]);
    await readMoney();
    await readMoney();
    assert.equal(world.reads, 1);
  });

  it("is not counted from the sandbox", async () => {
    stubEnv("IDLEBIZ_WHOP_SANDBOX", "1");
    openShop({ livemode: false });
    const world = fakeWhop([{ id: "pay_1", membership: "mem_1" }]);

    const { revenue } = await readMoney();
    assert.equal(revenue, null);
    assert.equal(world.reads, 0);
  });
});

const openSubscription = async () => {
  openShop({ every: "month" });
  store.createProduct({ description: "the next idea", name: "Next" });
  const world = fakeWhop([{ id: "pay_1", membership: "mem_1" }]);
  world.memberships.push("mem_1");
  await pumpOrders(NOW, "read");

  return world;
};

describe("retiring what sells on Whop", () => {
  it("takes it off sale and stops its members renewing", async () => {
    const world = await openSubscription();
    await retireProduct("acme", "dud", null);
    await switchOffRetiredLinks();

    assert.deepEqual(world.closed, ["plan_1"]);
    assert.deepEqual(world.cancelled, ["mem_1"]);
    assert.equal(store.listWhopOffers()[0]?.state.kind, "switched-off");
    assert.deepEqual(cardTitles(), []);
  });

  it("stops a member who joined after the last read, once the next one finds them", async () => {
    openShop({ every: "month" });
    store.createProduct({ description: "the next idea", name: "Next" });
    const world = fakeWhop([{ id: "pay_1", membership: "mem_late" }]);
    world.memberships.push("mem_late");
    await retireProduct("acme", "dud", null);
    await switchOffRetiredLinks();
    assert.deepEqual(world.cancelled, []);

    await pumpOrders(NOW, "read");
    await switchOffRetiredLinks();
    assert.deepEqual(world.cancelled, ["mem_late"]);
  });

  it("stops a member no order holds while Whop will not list its payments, or cards the founder", async () => {
    openShop({ every: "month" });
    store.createProduct({ description: "the next idea", name: "Next" });
    const world = fakeWhop([{ id: "pay_1", membership: "mem_1" }]);
    world.memberships.push("mem_1");
    world.readAnswer = 403;
    await pumpOrders(NOW, "read");
    assert.deepEqual(world.cancelled, []);

    await retireProduct("acme", "dud", null);
    world.cancelAnswer = 403;
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    assert.deepEqual(store.listOrders(), []);
    assert.ok(cardTitles().includes("Cancel subscription mem_1"));

    world.cancelAnswer = 200;
    await pumpOrders(NOW + 2 * CHECKOUTS_READ_MS, "read");
    assert.deepEqual(world.cancelled, ["mem_1"]);
  });

  it("still stops a known member for a reset while Whop will not list them", async () => {
    const world = await openSubscription();
    world.listAnswer = 500;
    const left = (await switchOffBeforeReset()) ?? "";
    assert.deepEqual(world.cancelled, ["mem_1"]);
    assert.ok(left.includes('every subscription to "The guide"'));
  });

  it("leaves a live sale alone while this launch talks to the sandbox", async () => {
    const world = await openSubscription();
    stubEnv("IDLEBIZ_WHOP_SANDBOX", "1");
    await retireProduct("acme", "dud", null);
    await switchOffRetiredLinks();
    assert.deepEqual([...world.closed, ...world.cancelled], []);
    assert.equal(store.listWhopOffers()[0]?.state.kind, "selling");

    restoreEnv();
    await switchOffRetiredLinks();
    assert.deepEqual([...world.closed, ...world.cancelled], ["plan_1", "mem_1"]);
  });

  it("hands the founder what Whop refuses to stop, naming Whop", async () => {
    const world = await openSubscription();
    world.closeAnswer = 403;
    world.cancelAnswer = 403;
    await retireProduct("acme", "dud", null);
    await switchOffRetiredLinks();

    const asks = store
      .listOpenTasks()
      .flatMap(({ state }) =>
        state.kind === "blocked" && state.ask.type === "action" ? [state.ask] : [],
      );

    assert.equal(asks.length, 2);
    assert.ok(asks.every(({ instructions }) => instructions.includes("In Whop's dashboard")));
    assert.ok(!asks.some(({ instructions }) => instructions.includes("Stripe")));
  });

  it("happens before a reset too, naming what is left at Whop", async () => {
    const world = await openSubscription();
    assert.equal(await switchOffBeforeReset(), null);
    assert.deepEqual(world.closed, ["plan_1"]);
    assert.deepEqual(world.cancelled, ["mem_1"]);

    world.closeAnswer = 403;
    const left = (await switchOffBeforeReset()) ?? "";
    assert.ok(left.includes("in Whop's dashboard, open Products"));
    assert.ok(!left.includes("Stripe"));
  });
});
