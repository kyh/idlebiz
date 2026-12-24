import { writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActivityEvent } from "@repo/domain/activity";
import { BadRequestError } from "@repo/domain/errors";
import { BET, PAID_URL, PRO_LINK, openBet, runAs } from "../test-support/tools.ts";
import { freshSave } from "../test-support/save.ts";
import * as store from "../store/store.ts";
import { fetchRealMetrics } from "../company/metrics.ts";
import { activityEvents } from "../company/activity.ts";
import { startProduct } from "../company/actions.ts";
import { callTool } from "./index.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";

interceptNetwork();

const root = freshSave();

const answerText = async (...call: Parameters<typeof callTool>) => {
  const { text } = await callTool(...call);

  return text;
};

describe("portfolio tools", () => {
  it("tells the room of a new product as whoever started it, the lead or the founder", async () => {
    const { ctx } = runAs("mae");
    await answerText(ctx, "create_product", { description: "Ships widgets", name: "Widget" });
    startProduct({ description: "Sells gadgets", name: "Gadget" }, null);
    assert.deepEqual(
      store
        .recentTeamMessages()
        .slice(-2)
        .map(({ from, text }) => ({ from, text })),
      [
        { from: { id: "mae", kind: "employee" }, text: "🆕 New product: Widget — Ships widgets" },
        { from: { kind: "founder" }, text: "🆕 New product: Gadget — Sells gadgets" },
      ],
    );
  });

  it("opens a bet for the lead and says how it is counted", async () => {
    const { ctx } = runAs("mae");
    const answer = await answerText(ctx, "open_bet", BET);
    const [bet] = store.listBets();
    assert.deepEqual(bet?.claim, { landingPath: `/b/${bet?.id}`, metric: "users" });
    assert.ok(answer.includes(`/b/${bet?.id}`));
  });

  it("opens a revenue bet counted by the money tagged with it", async () => {
    const { ctx } = runAs("mae");
    const answer = await answerText(ctx, "open_bet", { ...BET, metric: "revenue" });
    const [bet] = store.listBets();
    assert.deepEqual(bet?.claim, { metric: "revenue" });
    assert.ok(answer.includes(`"bet":"${bet?.id}"`));
  });

  it("turns a product or a bet past the portfolio's caps away as an answer, not a fault", async (t) => {
    const logged = t.mock.method(console, "error");
    const { ctx } = runAs("mae");

    for (const name of ["Two", "Three", "Four", "Five"]) {
      await answerText(ctx, "create_product", { description: name, name });
    }

    assert.equal(
      await answerText(ctx, "create_product", { description: "x", name: "Six" }),
      "The company already runs 5 products; kill_product one before starting another.",
    );

    for (const title of ["One", "Two", "Three"]) {
      await answerText(ctx, "open_bet", { ...BET, product: "acme", title });
    }

    assert.equal(
      await answerText(ctx, "open_bet", { ...BET, product: "acme" }),
      "Acme already carries 3 live bets; wait for a verdict or kill one first.",
    );
    assert.equal(store.listProducts().length, 5);
    assert.equal(store.listBets().length, 3);
    assert.equal(logged.mock.callCount(), 0);
  });

  it("starts no clock over a number nothing could read, and starts it once a source can", async () => {
    const { ctx } = runAs("mae");
    const visits = await openBet(ctx);
    await answerText(ctx, "open_bet", { ...BET, metric: "revenue", title: "Paid tier" });
    const money = store.listBets().find((b) => b.claim.metric === "revenue");

    if (!money) {
      throw new Error("no revenue bet opened");
    }

    const measure = (slug: string) => answerText(ctx, "measure_bet", { slug });

    assert.equal(
      await measure(money.id),
      'No source reads revenue yet — request_integration "stripe" for the founder to add the Stripe key IdleBiz charges with in the Setup window, or "whop" to sell there. Then measure_bet again.',
    );
    assert.match(await measure(visits.id), /No source reads users of/u);
    assert.deepEqual(
      store.listBets().map((b) => b.state.kind),
      ["open", "open"],
    );

    writeFileSync(
      path.join(root, "vault.json"),
      '{"STRIPE_SECRET_KEY":"sk_live_1","VERCEL_TOKEN":"token"}',
    );
    assert.match(await measure(money.id), /is measuring/u);
    assert.match(await measure(visits.id), /bind Vercel/u);
    store.setProductVercel(visits.productId, {
      projectId: "prj",
      projectName: "App",
      teamId: null,
    });
    assert.match(await measure(visits.id), /is measuring/u);
    assert.match(await measure(visits.id), /no open bet/u);
  });

  it("starts no clock on revenue while Stripe is in test mode", async () => {
    const { ctx } = runAs("mae");
    await answerText(ctx, "open_bet", { ...BET, metric: "revenue", title: "Paid tier" });
    const [money] = store.listBets();

    if (!money) {
      throw new Error("no revenue bet opened");
    }

    const measure = () => answerText(ctx, "measure_bet", { slug: money.id });
    const secrets = path.join(root, "vault.json");

    writeFileSync(secrets, '{"STRIPE_SECRET_KEY":"sk_test_1"}');
    assert.match(await measure(), /Stripe is in test mode — no charge counts/u);
    assert.equal(store.getBet(money.id)?.state.kind, "open");

    writeFileSync(secrets, '{"STRIPE_SECRET_KEY":"sk_live_1"}');
    assert.match(await measure(), /is measuring/u);
  });

  it("kills a revenue bet a test key read as unmeasured, so nothing learns from it", async () => {
    const { ctx } = runAs("mae");
    await answerText(ctx, "open_bet", { ...BET, metric: "revenue", title: "Paid tier" });
    const [money] = store.listBets();

    if (!money) {
      throw new Error("no revenue bet opened");
    }

    const testCharge = {
      amount_captured: 700,
      captured: true,
      created: Math.floor(Date.now() / 1000),
      currency: "usd",
      id: "ch_test",
      livemode: false,
      metadata: { bet: money.id },
      paid: true,
    };

    answerFetch(() => Promise.resolve(Response.json({ data: [testCharge], total_count: 1 })));

    const snap = await fetchRealMetrics("sk_test_1", store.listProducts(), store.listBets());

    for (const [betId, { reading, at }] of snap.betReadings) {
      store.setBetReading(betId, reading, at);
    }

    await answerText(ctx, "kill_bet", {
      reason: "no live Stripe to count it",
      slug: money.id,
    });

    assert.partialDeepStrictEqual(store.getBet(money.id)?.state, { kind: "killed", moved: null });
  });

  it("refuses a kill reason too long for a line in the room", async () => {
    const { ctx } = runAs("mae");
    const bet = await openBet(ctx);
    const kill = (reason: string) => answerText(ctx, "kill_bet", { reason, slug: bet.id });
    await assert.rejects(kill("x".repeat(201)), BadRequestError);
    assert.equal(store.getBet(bet.id)?.state.kind, "open");
    assert.match(await kill("x".repeat(200)), /Killed/u);
  });

  it("posts a bet the lead opens as the office's news, to the room and the feed alike", async () => {
    const { ctx } = runAs("mae");
    const heard: Extract<ActivityEvent, { kind: "chat" }>[] = [];

    const listen = (e: ActivityEvent) => {
      if (e.kind === "chat") {
        heard.push(e);
      }
    };

    activityEvents.on("activity", listen);

    try {
      await openBet(ctx);
      await answerText(ctx, "message_team", { text: "on it" });
    } finally {
      activityEvents.off("activity", listen);
    }

    const lines = [
      { from: { kind: "office" }, text: "🎲 New bet: Launch post — a post brings visitors" },
      { from: { id: "mae", kind: "employee" }, text: "on it" },
    ];

    assert.deepEqual(
      store.recentTeamMessages().map(({ from, text }) => ({ from, text })),
      lines,
    );
    assert.deepEqual(
      heard.map((e) => ({ from: e.payload.from, text: e.message })),
      lines,
    );
    assert.deepEqual(
      heard.map((e) => e.employeeId),
      [null, "mae"],
    );
  });

  it("keeps a long bet whole in the room, capping only the feed and free-form chat", async () => {
    const { ctx } = runAs("mae");
    const hypothesis = "h".repeat(600);
    const heard: string[] = [];

    const listen = (e: ActivityEvent) => {
      if (e.kind === "chat") {
        heard.push(e.message);
      }
    };

    activityEvents.on("activity", listen);

    try {
      await answerText(ctx, "open_bet", { ...BET, hypothesis });
      await answerText(ctx, "message_team", { text: "m".repeat(500) });
    } finally {
      activityEvents.off("activity", listen);
    }

    const news = `🎲 New bet: ${BET.title} — ${hypothesis}`;
    assert.deepEqual(
      store.recentTeamMessages().map(({ text }) => text),
      [news, "m".repeat(400)],
    );
    assert.deepEqual(heard, [news.slice(0, 400), "m".repeat(400)]);
  });
});

describe("name_product", () => {
  it("names the run's product for the lead, and tells the room and the feed", async () => {
    const { ctx } = runAs("mae");
    const [first] = store.listProducts();
    const id = first?.id ?? "";
    const heard: ActivityEvent[] = [];

    const listen = (e: ActivityEvent) => {
      heard.push(e);
    };

    activityEvents.on("activity", listen);
    let answer: string | null = null;

    try {
      answer = await answerText({ ...ctx, run: { ...ctx.run, productId: id } }, "name_product", {
        description: "Invoices that chase themselves.",
        name: "Ledgerly",
      });
    } finally {
      activityEvents.off("activity", listen);
    }

    assert.equal(answer, `${id} is now "Ledgerly": Invoices that chase themselves.`);
    assert.equal(store.getProduct(id)?.name, "Ledgerly");
    assert.deepEqual(
      store.recentTeamMessages().map(({ from, text }) => ({ from, text })),
      [
        {
          from: { kind: "office" },
          text: "🏷 Mae named the product: Ledgerly — Invoices that chase themselves.",
        },
      ],
    );
    assert.partialDeepStrictEqual(
      heard.find((e) => e.kind === "product.named"),
      {
        employeeId: "mae",
        message: "Ledgerly",
        payload: { productId: id },
      },
    );
  });

  it("names the product it is given, and answers a store refusal as the sentence to read", async () => {
    const { ctx } = runAs("mae");
    const gadget = store.createProduct({ description: "x", name: "Gadget" });
    const draft = { description: "A thing.", name: "Widget" };
    await answerText(ctx, "name_product", { ...draft, product: gadget.id });
    assert.equal(store.getProduct(gadget.id)?.name, "Widget");
    assert.match(
      await answerText(ctx, "name_product", { ...draft, product: "nope" }),
      /No product "nope" here/u,
    );
  });

  it("turns anyone but the lead away", async () => {
    const { ctx } = runAs("priya");
    const before = store.listProducts()[0]?.name;
    assert.match(
      await answerText(ctx, "name_product", { description: "x", name: "Mine" }),
      /Only the team lead names a product/u,
    );
    assert.equal(store.listProducts()[0]?.name, before);
  });
});

describe("open_bet", () => {
  it("lets visitors take four weeks to come and money sixty days, and no longer", async () => {
    const { ctx } = runAs("mae");
    const wager = { ...BET, product: "acme" };
    const longest = { revenue: 1440, users: 672 };

    for (const [metric, windowHours] of Object.entries(longest)) {
      await answerText(ctx, "open_bet", { ...wager, metric, title: metric, windowHours });
      await assert.rejects(
        answerText(ctx, "open_bet", { ...wager, metric, windowHours: windowHours + 1 }),
        BadRequestError,
      );
    }

    assert.deepEqual(
      store.listBets().map((bet) => bet.windowHours),
      [1440, 672],
    );
  });
});

describe("kill_product", () => {
  it("leaves a product people still subscribe to for the founder to retire", async () => {
    const { ctx } = runAs("mae");
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    store.recordOrder({
      collectedCents: 900,
      createdAt: 1,
      delivery: null,
      email: "ada@example.com",
      id: "order-ada",
      kind: "link",
      livemode: true,
      name: "Pro plan",
      paymentIntent: null,
      productId: side.id,
      sessionId: "cs_ada",
      subscription: {
        endsAt: null,
        handedOver: false,
        id: "sub_ada",
        linkId: PRO_LINK.id,
        status: "active",
      },
    });
    writeFileSync(
      path.join(root, "vault.json"),
      JSON.stringify({ STRIPE_SECRET_KEY: "sk_live_founder" }),
    );
    answerFetch((url: string) =>
      url.endsWith("/v1/subscriptions/sub_ada")
        ? Response.json({ cancel_at: null, id: "sub_ada", status: "active" })
        : undefined,
    );

    const answer = await answerText(ctx, "kill_product", { reason: "dud", slug: side.id });
    assert.ok(
      answer.startsWith(
        `1 subscriber has paid for time on ${side.id} that has not run out, so only the founder can retire it`,
      ),
    );
    assert.notEqual(store.getProduct(side.id), null);
  });

  it("asks Stripe who still pays, counting a new buyer and one who cancelled with time left", async () => {
    writeFileSync(
      path.join(root, "vault.json"),
      JSON.stringify({ STRIPE_SECRET_KEY: "sk_live_founder" }),
    );
    const { ctx } = runAs("mae");
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    store.recordChargeLink({
      ...PRO_LINK,
      productId: side.id,
      subscription: {
        every: "month",
        manageUrl: "https://billing.stripe.com/p/login/acme",
        priceId: "price_pro",
      },
    });
    const soon = Math.floor(Date.now() / 1000) + 86_400;
    answerFetch(() =>
      Response.json({
        data: [
          { cancel_at: null, id: "sub_new", status: "active" },
          { cancel_at: soon, id: "sub_leaving", status: "active" },
          { cancel_at: null, ended_at: 1, id: "sub_over", status: "canceled" },
        ],
        has_more: false,
      }),
    );
    const answer = await answerText(ctx, "kill_product", { reason: "dud", slug: side.id });
    assert.ok(answer.startsWith(`2 subscribers have paid for time on ${side.id}`));

    answerFetch(() => Response.json({}, { status: 500 }));
    const unread = await answerText(ctx, "kill_product", { reason: "dud", slug: side.id });
    assert.ok(unread.startsWith("Nothing was retired: "));

    writeFileSync(
      path.join(root, "vault.json"),
      JSON.stringify({ STRIPE_SECRET_KEY: "sk_test_founder" }),
    );
    answerFetch(() => Response.json({ data: [], has_more: false }));
    const testKey = await answerText(ctx, "kill_product", { reason: "dud", slug: side.id });
    assert.ok(testKey.includes("IdleBiz has no Stripe key it can use for them"));
    assert.notEqual(store.getProduct(side.id), null);
  });

  it("retires the product and says which of its payment links Stripe switched off", async () => {
    writeFileSync(
      path.join(root, "vault.json"),
      JSON.stringify({ STRIPE_SECRET_KEY: "sk_live_founder" }),
    );
    const { ctx } = runAs("mae");
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    store.recordChargeLink({ ...PRO_LINK, productId: side.id });
    store.recordChargeLink({
      ...PRO_LINK,
      id: "plink_gone",
      name: "Old plan",
      productId: side.id,
      url: "https://buy.stripe.com/gone",
    });
    answerFetch((url: string) =>
      Promise.resolve(
        url.endsWith("/plink_gone")
          ? Response.json({ error: { message: "No such payment_link" } }, { status: 404 })
          : Response.json({ active: false, id: PRO_LINK.id }),
      ),
    );

    const answer = await answerText(ctx, "kill_product", { reason: "dud", slug: side.id });

    assert.equal(store.getProduct(side.id), null);
    assert.ok(
      answer.includes(`Its payment links: "Pro plan" ${PAID_URL} is switched off at Stripe `),
    );
    assert.ok(
      answer.includes(
        '"Old plan" https://buy.stripe.com/gone is still on at Stripe, which would not switch it off (No such payment_link): the founder switches it off by hand. Each order already paid still ships, and still counts.',
      ),
    );
  });
});
