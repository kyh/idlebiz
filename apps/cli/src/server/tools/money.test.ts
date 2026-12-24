import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { BadRequestError } from "@repo/domain/errors";
import type { JsonValue } from "@repo/domain/json";
import type { RunContext } from "./define.ts";
import type { StripeAnswer } from "../test-support/tools.ts";
import {
  BET,
  DESIGN_SHA,
  LISTED_URL,
  PAID_URL,
  PRO_LINK,
  TOKEN,
  VERCEL,
  answerText,
  replayingStripe,
  revenueBet,
  runAs,
} from "../test-support/tools.ts";
import { freshSave } from "../test-support/save.ts";
import * as store from "../store/store.ts";
import { callTool } from "./index.ts";
import { openUnlockPage } from "../orders/unlock-page.ts";
import { stripeAccess, stripePaymentLink } from "../stripe/links.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";

interceptNetwork();

const root = freshSave();

const LINK = { amountUsd: 9, delivery: "Email the key", name: "Pro plan" };
const DELIVERED = ' delivering "Email the key" and email each buyer how to get it';
const ACTION = `payment link "Pro plan" at $9.00 on acme${DELIVERED}`;

const SOLD =
  " The founder gets a card for each paid checkout, with the buyer's email and your delivery. The company has no email yet, so no buyer is mailed their way back in: request_integration for email before you share the link.";

const fakeStripe = () => {
  const sent: { endpoint: string; auth: string | null; form: Record<string, string> }[] = [];
  answerFetch((url: string, init: RequestInit) => {
    const endpoint = new URL(url).pathname;
    sent.push({
      auth: new Headers(init.headers).get("Authorization"),
      endpoint,
      form: Object.fromEntries(new URLSearchParams(z.string().catch("").parse(init.body))),
    });

    if (endpoint.startsWith("/v1/payment_links/")) {
      return Promise.resolve(Response.json({ active: false, id: "plink_pro" }));
    }

    return Promise.resolve(
      Response.json(
        endpoint === "/v1/prices" ? { id: "price_1" } : { id: "plink_pro", url: PAID_URL },
      ),
    );
  });

  return sent;
};

const chargingRun = (key: string | null = "sk_live_founder") => {
  if (key !== null) {
    writeFileSync(path.join(root, "vault.json"), JSON.stringify({ STRIPE_SECRET_KEY: key }));
  }

  const run = runAs("priya");
  const stripe = fakeStripe();

  const ctx: RunContext = {
    ...run.ctx,
    createPaymentLink: stripePaymentLink,
    run: { ...run.ctx.run, productId: "acme" },
    stripeAccess: () => Promise.resolve({ kind: "granted" }),
  };

  return { ...run, ctx, stripe };
};

const UNLOCK = "https://play.acme.dev/unlock";
const PAID_PAGE = { amountUsd: 9, name: "Pro plan" };
const UNLOCK_ACTION = `payment link "Pro plan" at $9.00 on acme then send buyers to ${UNLOCK} and email each buyer how to get it`;

const landingRun = () => {
  const run = chargingRun(null);
  writeFileSync(
    path.join(root, "vault.json"),
    JSON.stringify({ STRIPE_SECRET_KEY: "sk_live_founder", VERCEL_TOKEN: TOKEN }),
  );
  store.setProductVercel("acme", VERCEL);
  const hostsAsked: string[] = [];
  const opened: string[] = [];

  const letIn = (url: string) => {
    opened.push(url);

    return new Response("home");
  };

  answerFetch((url: string) => (url.startsWith(UNLOCK) ? letIn(url) : undefined));

  const ctx: RunContext = {
    ...run.ctx,
    openUnlockPage,
    productionHosts: (_binding, token) => {
      hostsAsked.push(token);

      return Promise.resolve({ hosts: ["acme-site.vercel.app", "play.acme.dev"], kind: "listed" });
    },
  };

  return { ...run, ctx, hostsAsked, opened };
};

describe("create_payment_link", () => {
  it("holds the first call for the founder's sign-off, and asks Stripe nothing", async () => {
    const { ctx, asked, stripe } = chargingRun();
    const bet = revenueBet();
    const action = `payment link "Pro plan" at $9.00 on acme for bet ${bet.id}${DELIVERED}`;

    assert.equal(
      await answerText(ctx, "create_payment_link", { ...LINK, bet: bet.id }),
      `Held for the founder's sign-off on "${action}". End your turn: the task resumes on their answer, and calling the tool again then runs it.`,
    );
    assert.deepEqual(asked, [{ command: action, rule: "payments", type: "approval" }]);
    assert.deepEqual(stripe, []);
  });

  it("refuses a sign-off never asked for when the run already asked the founder something", async () => {
    const { ctx, asked, stripe } = chargingRun();
    await answerText(ctx, "ask_boss", { action: "Verify the email", instructions: "..." });

    const unsent = await callTool(ctx, "create_payment_link", LINK);
    assert.equal(unsent?.kind, "refused");
    const said = unsent?.text;
    assert.ok(said.includes(`Held for the founder's sign-off on "payment link`));
    assert.ok(said.includes("The founder was not asked"));
    assert.ok(!said.includes("the task resumes on their answer"));
    assert.equal(asked.length, 1);
    assert.partialDeepStrictEqual(asked, [{ type: "action" }]);
    assert.deepEqual(stripe, []);
  });

  it("once signed off, prices it in cents and tags the payment for the product and the bet", async () => {
    const { ctx, stripe } = chargingRun();
    const bet = revenueBet();
    store.grantApproval(
      ctx.run.taskId,
      `payment link "Pro plan" at $9.00 on acme for bet ${bet.id}${DELIVERED}`,
    );

    assert.equal(
      await answerText(ctx, "create_payment_link", { ...LINK, bet: bet.id }),
      `Created a payment link for "Pro plan" at $9.00 on Acme: ${PAID_URL}${SOLD}`,
    );
    assert.deepEqual(stripe, [
      {
        auth: "Bearer sk_live_founder",
        endpoint: "/v1/prices",
        form: { currency: "usd", "product_data[name]": "Pro plan", unit_amount: "900" },
      },
      {
        auth: "Bearer sk_live_founder",
        endpoint: "/v1/payment_links",
        form: {
          "line_items[0][price]": "price_1",
          "line_items[0][quantity]": "1",
          "metadata[bet]": bet.id,
          "metadata[delivery]": "Email the key",
          "metadata[product]": "acme",
          "payment_intent_data[metadata][bet]": bet.id,
          "payment_intent_data[metadata][product]": "acme",
        },
      },
    ]);
    assert.deepEqual(
      { ...store.getChargeLink("plink_pro"), createdAt: 1 },
      {
        ...PRO_LINK,
        betId: bet.id,
        delivery: "Email the key",
      },
    );
    assert.match(
      await answerText(ctx, "create_payment_link", { ...LINK, bet: bet.id }),
      /Held for the founder's sign-off/u,
    );
    assert.equal(stripe.length, 2);
  });

  it("keeps and switches off a link Stripe made while its product retired", async () => {
    const { ctx, stripe } = chargingRun();
    const side = store.createProduct({ description: "a side project", name: "Side" });
    store.grantApproval(
      ctx.run.taskId,
      `payment link "Pro plan" at $9.00 on ${side.id}${DELIVERED}`,
    );

    const retiring: RunContext = {
      ...ctx,
      createPaymentLink: async (req) => {
        const made = await stripePaymentLink(req);
        store.killProduct(side.id, "dud", null);

        return made;
      },
    };

    const answer = await answerText(retiring, "create_payment_link", {
      ...LINK,
      product: side.id,
    });

    assert.deepEqual(
      stripe.map((s) => s.endpoint),
      ["/v1/prices", "/v1/payment_links", "/v1/payment_links/plink_pro"],
    );
    assert.partialDeepStrictEqual(store.getChargeLink("plink_pro"), {
      productId: side.id,
      state: { by: "idlebiz", kind: "switched-off" },
    });
    assert.ok(
      answer.includes(
        `Side was retired while its payment link was being made. Its link "Pro plan" ${PAID_URL} is switched off at Stripe `,
      ),
    );
  });

  it("gets back the link a timed-out create made when signed for again, rather than make a second", async () => {
    const { ctx } = chargingRun();
    const replays = new Map<string, Record<string, string>>();
    let links = 0;
    let timeouts = 1;
    answerFetch((url: string, init: RequestInit) => {
      const endpoint = new URL(url).pathname;
      const key = new Headers(init.headers).get("Idempotency-Key");
      const replay = key === null ? undefined : replays.get(key);

      if (replay !== undefined) {
        return Promise.resolve(Response.json(replay));
      }

      if (endpoint === "/v1/prices") {
        return Promise.resolve(Response.json({ id: "price_1" }));
      }

      links += 1;
      const link = { id: `plink_${links}`, url: `https://buy.stripe.com/${links}` };

      if (key !== null) {
        replays.set(key, link);
      }

      if (timeouts > 0) {
        timeouts -= 1;

        return Promise.reject(
          new DOMException("The operation was aborted due to timeout", "TimeoutError"),
        );
      }

      return Promise.resolve(Response.json(link));
    });

    const call = () => {
      store.grantApproval(ctx.run.taskId, ACTION);

      return answerText(ctx, "create_payment_link", LINK);
    };

    assert.match(await call(), /Stripe made no payment link/u);
    assert.match(await call(), /https:\/\/buy\.stripe\.com\/1/u);
    assert.match(await call(), /https:\/\/buy\.stripe\.com\/1/u);

    assert.equal(links, 1);
    assert.deepEqual(
      store.paymentLinks().map((l) => l.link.id),
      ["plink_1"],
    );
  });

  it("makes the link when signed for again after Stripe answered the create with a failure", async () => {
    const { ctx } = chargingRun();
    let failures = 1;
    replayingStripe((endpoint): StripeAnswer => {
      if (endpoint === "/v1/prices") {
        return { body: { id: "price_1" }, status: 200 };
      }

      if (failures > 0) {
        failures -= 1;

        return {
          body: { error: { message: "An unknown error occurred" } },
          status: 500,
        };
      }

      return { body: { id: "plink_pro", url: PAID_URL }, status: 200 };
    });

    const call = () => {
      store.grantApproval(ctx.run.taskId, ACTION);

      return answerText(ctx, "create_payment_link", LINK);
    };

    assert.match(await call(), /Stripe made no payment link: An unknown error occurred/u);
    const made = await call();
    assert.ok(made.includes(PAID_URL));
    assert.deepEqual(
      store.paymentLinks().map((l) => l.link.id),
      ["plink_pro"],
    );
  });

  it("says the link may stand on Stripe when Stripe took the create but answered in a shape IdleBiz does not read, and reports it", async (t) => {
    const logged = t.mock.method(console, "error");
    const { ctx } = chargingRun();
    replayingStripe((endpoint): StripeAnswer =>
      endpoint === "/v1/prices"
        ? { body: { id: "price_1" }, status: 200 }
        : { body: { id: "plink_pro", link: PAID_URL }, status: 200 },
    );
    store.grantApproval(ctx.run.taskId, ACTION);

    const made = await callTool(ctx, "create_payment_link", LINK);
    assert.equal(made.kind, "refused");
    assert.ok(made.text.includes("Stripe may have made the payment link"));
    assert.deepEqual(
      logged.mock.calls.map(({ arguments: [label, detail] }) => [
        String(label),
        detail instanceof z.ZodError,
      ]),
      [["[Stripe payment link]", true]],
    );
    assert.deepEqual(store.paymentLinks(), []);
  });

  for (const { replayed, what } of [
    { replayed: { link: PAID_URL, object: "payment_link" }, what: "names no link" },
    { replayed: { id: "plink_pro", link: PAID_URL }, what: "names a link Stripe won't look up" },
  ]) {
    it(`still says the link may stand on Stripe when signed for again and the replay ${what}`, async (t) => {
      const logged = t.mock.method(console, "error");
      const { ctx } = chargingRun();
      replayingStripe((endpoint): StripeAnswer =>
        endpoint === "/v1/prices"
          ? { body: { id: "price_1" }, status: 200 }
          : { body: replayed, status: 200 },
      );

      const call = () => {
        store.grantApproval(ctx.run.taskId, ACTION);

        return callTool(ctx, "create_payment_link", LINK);
      };

      const made = await call();
      const replayedMade = await call();
      assert.ok(made.text.includes("Stripe may have made the payment link"));
      assert.ok(replayedMade.text.includes("Stripe may have made the payment link"));
      assert.equal(logged.mock.callCount(), 2);
      assert.deepEqual(store.paymentLinks(), []);
    });
  }

  it("records a replayed link Stripe won't look up, rather than say Stripe made none", async () => {
    const replays = new Map<string, JsonValue>();

    const stripe = (url: string, init: RequestInit = {}) => {
      if (init.method !== "POST") {
        return Promise.resolve(
          Response.json({ error: { message: "An unknown error occurred" } }, { status: 500 }),
        );
      }

      const key = new Headers(init.headers).get("Idempotency-Key") ?? "";
      const replay = replays.get(key);

      if (replay !== undefined) {
        return Promise.resolve(
          Response.json(replay, { headers: { "Idempotent-Replayed": "true" } }),
        );
      }

      const made: JsonValue =
        new URL(url).pathname === "/v1/prices"
          ? { id: "price_1" }
          : { active: true, id: "plink_pro", url: PAID_URL };

      replays.set(key, made);

      return Promise.resolve(Response.json(made));
    };

    const make = () => {
      const { ctx } = chargingRun();
      answerFetch(stripe);
      store.grantApproval(ctx.run.taskId, ACTION);

      return answerText(ctx, "create_payment_link", LINK);
    };

    const made = await make();
    assert.ok(made.includes(PAID_URL));
    rmSync(root, { force: true, recursive: true });
    store.initStore();

    const remade = await make();
    assert.ok(
      remade.includes(`Created a payment link for "Pro plan" at $9.00 on Acme: ${PAID_URL}`),
    );
    assert.deepEqual(
      store.paymentLinks().map(({ link }) => [link.id, link.state.kind]),
      [["plink_pro", "selling"]],
    );
  });

  it("makes a new link rather than record one Stripe replays that is switched off since", async () => {
    const replays = new Map<string, JsonValue>();
    const active = new Map<string, boolean>();

    const stripe = (url: string, init: RequestInit = {}) => {
      const { pathname } = new URL(url);
      const id = pathname.split("/").at(-1) ?? "";

      if (init.method !== "POST") {
        return Promise.resolve(Response.json({ active: active.get(id), id }));
      }

      const key = new Headers(init.headers).get("Idempotency-Key") ?? "";
      const replay = replays.get(key);

      if (replay !== undefined) {
        return Promise.resolve(
          Response.json(replay, { headers: { "Idempotent-Replayed": "true" } }),
        );
      }

      const n = active.size + 1;

      const made: JsonValue =
        pathname === "/v1/prices"
          ? { id: `price_${n}` }
          : { active: true, id: `plink_${n}`, url: `https://buy.stripe.com/${n}` };

      if (pathname === "/v1/payment_links") {
        active.set(`plink_${n}`, true);
      }

      replays.set(key, made);

      return Promise.resolve(Response.json(made));
    };

    const make = () => {
      const { ctx } = chargingRun();
      answerFetch(stripe);
      store.grantApproval(ctx.run.taskId, ACTION);

      return answerText(ctx, "create_payment_link", LINK);
    };

    assert.match(await make(), /https:\/\/buy\.stripe\.com\/1/u);
    active.set("plink_1", false);
    rmSync(root, { force: true, recursive: true });
    store.initStore();

    assert.match(
      await make(),
      /Created a payment link for "Pro plan" at \$9\.00 on Acme: https:\/\/buy\.stripe\.com\/2/u,
    );
    assert.deepEqual(
      store.paymentLinks().map(({ link }) => [link.id, link.state.kind]),
      [["plink_2", "selling"]],
    );
  });

  it("tags the product alone when no bet is named, charging whole cents", async () => {
    const { ctx, stripe } = chargingRun();
    const side = store.createProduct({ description: "a side project", name: "Side" });
    store.grantApproval(
      ctx.run.taskId,
      `payment link "Pro plan" at $12.50 on ${side.id}${DELIVERED}`,
    );

    const answer = await answerText(ctx, "create_payment_link", {
      ...LINK,
      amountUsd: 12.499,
      name: "  Pro plan ",
      product: side.id,
    });

    assert.ok(answer.includes(PAID_URL));
    assert.equal(stripe.map(({ form }) => form).length, 2);
    assert.partialDeepStrictEqual(
      stripe.map(({ form }) => form),
      [
        { unit_amount: "1250" },
        { "metadata[product]": side.id, "payment_intent_data[metadata][product]": side.id },
      ],
    );
    assert.ok(!Object.keys(stripe[1]?.form ?? {}).includes("metadata[bet]"));
  });

  it("keeps a delivery on the link alone, where each checkout carries it to the founder's card", async () => {
    const { ctx, stripe } = chargingRun();
    store.grantApproval(
      ctx.run.taskId,
      'payment link "Pro plan" at $9.00 on acme delivering "Email the licence key from keys.txt" and email each buyer how to get it',
    );

    const answer = await answerText(ctx, "create_payment_link", {
      ...LINK,
      delivery: " Email the licence key from keys.txt ",
    });

    assert.ok(answer.includes("The founder gets a card for each paid checkout"));
    assert.partialDeepStrictEqual(stripe[1]?.form, {
      "metadata[delivery]": "Email the licence key from keys.txt",
      "metadata[product]": "acme",
    });
    assert.ok(
      !Object.keys(stripe[1]?.form ?? {}).includes("payment_intent_data[metadata][delivery]"),
    );
  });

  it("has the founder sign the delivery they owe each buyer, so another delivery is signed anew", async () => {
    const { ctx, asked, stripe } = chargingRun();
    store.grantApproval(ctx.run.taskId, ACTION);

    const held = await answerText(ctx, "create_payment_link", {
      ...LINK,
      delivery: "Mail each buyer a signed print",
    });

    assert.ok(held.includes("Held for the founder's sign-off"));
    assert.deepEqual(asked, [
      {
        command:
          'payment link "Pro plan" at $9.00 on acme delivering "Mail each buyer a signed print" and email each buyer how to get it',
        rule: "payments",
        type: "approval",
      },
    ]);
    assert.deepEqual(stripe, []);
  });

  it("leaves a Stripe card, not a sign-off, for a delivery the key cannot read checkouts for", async () => {
    const run = chargingRun();

    const ctx: RunContext = {
      ...run.ctx,
      stripeAccess: (_key, need) =>
        Promise.resolve(
          need === "checkout"
            ? {
                kind: "refused",
                reason: "The provided key does not have rak_checkout_session_read",
              }
            : { kind: "granted" },
        ),
    };

    const answer = await answerText(ctx, "create_payment_link", {
      ...LINK,
      delivery: "Email the PDF",
    });

    assert.ok(answer.includes("Stripe won't let IdleBiz's key read checkouts"));
    assert.equal(run.asked.length, 1);
    assert.partialDeepStrictEqual(run.asked, [{ integration: "stripe", type: "integration" }]);
    assert.deepEqual(run.stripe, []);
  });

  it("leaves a Stripe card, and spends no sign-off, while Stripe turns the saved key away", async () => {
    const run = chargingRun("rk_live_rolledkey123");
    const action = ACTION;
    store.grantApproval(run.ctx.run.taskId, action);
    const asked: string[] = [];
    answerFetch((url: string) => {
      asked.push(new URL(url).pathname);

      return Promise.resolve(
        Response.json(
          { error: { message: "Expired API Key provided: rk_live_*****y123" } },
          { status: 401 },
        ),
      );
    });
    const ctx: RunContext = { ...run.ctx, stripeAccess };

    const answer = await answerText(ctx, "create_payment_link", LINK);
    assert.ok(
      answer.includes(
        "Stripe won't let IdleBiz's key make payment links: the founder has a Stripe card waiting",
      ),
    );
    assert.ok(answer.includes("this task resumes automatically once a live key is saved"));
    assert.deepEqual(asked, ["/v1/payment_links"]);
    assert.deepEqual(run.asked, [
      {
        integration: "stripe",
        productId: null,
        reason:
          "Stripe won't let IdleBiz's key make payment links, which charging through one needs (Expired API Key provided: rk_live_*****y123): in the Setup window, paste over it a key whose restricted permissions include Write on Payment Links, Prices and Products, or your secret key",
        type: "integration",
      },
    ]);
    assert.equal(store.consumeApproval(ctx.run.taskId, action), true);
  });

  it("leaves a Stripe card when Stripe turns the key away from making the link after all", async () => {
    const { ctx, asked } = chargingRun();
    answerFetch(() =>
      Promise.resolve(
        Response.json(
          { error: { message: "The provided key does not have the required permissions" } },
          { status: 403 },
        ),
      ),
    );
    store.grantApproval(ctx.run.taskId, ACTION);

    assert.match(
      await answerText(ctx, "create_payment_link", LINK),
      /Stripe won't let IdleBiz's key make payment links: the founder has a Stripe card waiting/u,
    );
    assert.equal(asked.length, 1);
    assert.partialDeepStrictEqual(asked, [{ integration: "stripe", type: "integration" }]);
    assert.ok(
      JSON.stringify(asked).includes("(The provided key does not have the required permissions)"),
    );
    assert.deepEqual(store.paymentLinks(), []);
  });

  it("quotes the name in what the founder signs, so it cannot pose as the price", async () => {
    const { ctx, asked } = chargingRun();
    await answerText(ctx, "create_payment_link", {
      ...LINK,
      amountUsd: 500,
      name: 'Tip" at $1.00 on acme',
    });
    assert.deepEqual(asked, [
      {
        command: String.raw`payment link "Tip\" at $1.00 on acme" at $500.00 on acme` + DELIVERED,
        rule: "payments",
        type: "approval",
      },
    ]);
  });

  for (const { hidden, what } of [
    { hidden: "\u202E", what: "a direction override" },
    { hidden: "\u200B", what: "a zero-width space" },
    { hidden: "\n", what: "a line break" },
  ]) {
    it(`refuses a name holding ${what}, which could redraw the price the founder reads`, async () => {
      const { ctx, asked, stripe } = chargingRun();
      const name = `Tip ${hidden}emca no 00.1$ ta `;
      await assert.rejects(
        answerText(ctx, "create_payment_link", { ...LINK, amountUsd: 500, name }),
        BadRequestError,
      );
      assert.deepEqual(asked, []);
      assert.deepEqual(stripe, []);
    });
  }

  it("leaves the founder a Stripe card, not a sign-off, while IdleBiz has no key", async () => {
    const { ctx, asked, stripe } = chargingRun(null);
    const answer = await answerText(ctx, "create_payment_link", LINK);
    assert.ok(answer.includes("a Stripe card waiting that takes them to the Setup window"));
    assert.ok(answer.includes("this task resumes automatically once a live key is saved"));
    assert.deepEqual(asked, [
      {
        integration: "stripe",
        productId: null,
        reason: 'to sell "Pro plan" at $9.00 through a payment link',
        type: "integration",
      },
    ]);
    assert.deepEqual(stripe, []);
  });

  it("raises no card for a link it could not make anyway", async () => {
    const { ctx, asked } = chargingRun(null);
    assert.match(
      await answerText(ctx, "create_payment_link", { ...LINK, bet: "no-such-bet" }),
      /is not a revenue bet on acme/u,
    );
    assert.deepEqual(asked, []);
  });

  it("refuses a bet whose money the link could not be counted for", async () => {
    const { ctx, asked, stripe } = chargingRun();
    const side = store.createProduct({ description: "a side project", name: "Side" });
    const elsewhere = revenueBet(side.id);

    const visitors = store.openBet({
      ...BET,
      landingPath: null,
      metric: "users",
      productId: "acme",
    });

    const killed = revenueBet();
    store.killBet(killed.id, "dud", Date.now());

    for (const bet of [elsewhere, visitors, killed, { id: "no-such-bet" }]) {
      assert.equal(
        await answerText(ctx, "create_payment_link", { ...LINK, bet: bet.id }),
        `"${bet.id}" is not a revenue bet on acme that is open or measuring — read_bets lists every live bet, what it counts and its product.`,
      );
    }

    assert.deepEqual(asked, []);
    assert.deepEqual(stripe, []);
  });

  it("still makes a signed link for a bet the lead measures while it waited, since that money counts", async () => {
    const { ctx, stripe } = chargingRun();
    const bet = revenueBet();
    store.grantApproval(
      ctx.run.taskId,
      `payment link "Pro plan" at $9.00 on acme for bet ${bet.id}${DELIVERED}`,
    );
    store.measureBet(bet.id, Date.now());

    assert.match(
      await answerText(ctx, "create_payment_link", { ...LINK, bet: bet.id }),
      /Created a payment link/u,
    );
    assert.notDeepEqual(stripe, []);
  });

  it("says a test key's link takes no real money", async () => {
    const { ctx } = chargingRun("sk_test_founder");
    store.grantApproval(ctx.run.taskId, ACTION);
    assert.equal(
      await answerText(ctx, "create_payment_link", LINK),
      `Created a payment link for "Pro plan" at $9.00 on Acme: ${PAID_URL}${SOLD} Stripe is in test mode: the link takes no real money, and what it takes counts for nothing unless a developer's launch opts in to count test money.`,
    );
  });

  it("has the founder sign the page paying buyers land on, and asks Stripe nothing yet", async () => {
    const { ctx, asked, hostsAsked, stripe } = landingRun();
    store.grantApproval(ctx.run.taskId, ACTION);

    assert.equal(
      await answerText(ctx, "create_payment_link", { ...PAID_PAGE, afterPaymentUrl: UNLOCK }),
      `Held for the founder's sign-off on "${UNLOCK_ACTION}". End your turn: the task resumes on their answer, and calling the tool again then runs it.`,
    );
    assert.deepEqual(asked, [{ command: UNLOCK_ACTION, rule: "payments", type: "approval" }]);
    assert.deepEqual(hostsAsked, [TOKEN]);
    assert.deepEqual(stripe, []);
  });

  for (const { page, sent } of [
    {
      page: UNLOCK,
      sent: "https://play.acme.dev/unlock?session_id={CHECKOUT_SESSION_ID}",
    },
    {
      page: "https://PLAY.acme.dev/unlock?level=2#top",
      sent: "https://play.acme.dev/unlock?level=2&session_id={CHECKOUT_SESSION_ID}#top",
    },
  ]) {
    it(`once signed off, has Stripe send each buyer to ${page} with their checkout session`, async () => {
      const { ctx, stripe } = landingRun();
      const signed = new URL(page).href;
      store.grantApproval(
        ctx.run.taskId,
        `payment link "Pro plan" at $9.00 on acme then send buyers to ${signed} and email each buyer how to get it`,
      );

      const answer = await answerText(ctx, "create_payment_link", {
        ...PAID_PAGE,
        afterPaymentUrl: page,
      });

      assert.equal(
        answer,
        `Created a payment link for "Pro plan" at $9.00 on Acme: ${PAID_URL} Each buyer who pays lands on ${signed} with a session_id naming their checkout session: unlock only what the product's server reads there as paid on this link, plink_pro. Deploy that id before you share the link, or every buyer is refused. The company has no email yet, so no buyer is mailed their way back in: request_integration for email before you share the link.`,
      );
      assert.deepEqual(stripe[1], {
        auth: "Bearer sk_live_founder",
        endpoint: "/v1/payment_links",
        form: {
          "after_completion[redirect][url]": sent,
          "after_completion[type]": "redirect",
          "line_items[0][price]": "price_1",
          "line_items[0][quantity]": "1",
          "metadata[product]": "acme",
          "payment_intent_data[metadata][product]": "acme",
        },
      });
    });
  }

  for (const { page, said } of [
    {
      page: "http://play.acme.dev/unlock",
      said: "http://play.acme.dev/unlock is not https: buyers who paid are sent only to an https page on the product's own domain.",
    },
    {
      page: "data:text/html,paid",
      said: "data:text/html,paid is not https",
    },
    {
      page: "https://me:pw@play.acme.dev/unlock",
      said: "carries a login: the page buyers land on has to be public",
    },
    {
      page: "https://play.acme.dev/unlock?session_id=cs_live_paid",
      said: "already has a session_id: IdleBiz adds it",
    },
    {
      page: "https://play.acme.dev:8443/unlock",
      said: "https://play.acme.dev:8443/unlock names port 8443: Vercel serves the product only on https's own port, so name the page without one.",
    },
    {
      page: "https://acme.example.com/unlock",
      said: "https://acme.example.com/unlock is not on Acme's production domains (acme-site.vercel.app, play.acme.dev): buyers who paid are sent only to a page the product itself serves, where its server checks their checkout.",
    },
  ]) {
    it(`refuses a landing page the product does not serve: ${page}`, async () => {
      const { ctx, asked, stripe } = landingRun();

      const answer = await answerText(ctx, "create_payment_link", {
        ...PAID_PAGE,
        afterPaymentUrl: page,
      });

      assert.ok(answer.includes(said));
      assert.deepEqual(asked, []);
      assert.deepEqual(stripe, []);
    });
  }

  it("refuses a landing page that is no URL as the caller's error", async () => {
    const { ctx, stripe } = landingRun();
    await assert.rejects(
      answerText(ctx, "create_payment_link", { ...PAID_PAGE, afterPaymentUrl: "/unlock" }),
      BadRequestError,
    );
    assert.deepEqual(stripe, []);
  });

  it("tells a product with no Vercel project to deploy its landing page first", async () => {
    const { ctx, hostsAsked, stripe } = landingRun();
    store.setProductVercel("acme", null);
    assert.equal(
      await answerText(ctx, "create_payment_link", { ...PAID_PAGE, afterPaymentUrl: UNLOCK }),
      "Acme has no Vercel project yet: deploy the page buyers land on, which makes one, then make the link.",
    );
    assert.deepEqual(hostsAsked, []);
    assert.deepEqual(stripe, []);
  });

  it("leaves a Vercel card while it cannot check where the product is served", async () => {
    const { ctx, asked, hostsAsked, stripe } = landingRun();
    writeFileSync(
      path.join(root, "vault.json"),
      JSON.stringify({ STRIPE_SECRET_KEY: "sk_live_founder" }),
    );
    assert.match(
      await answerText(ctx, "create_payment_link", { ...PAID_PAGE, afterPaymentUrl: UNLOCK }),
      /Vercel is not connected/u,
    );
    assert.deepEqual(asked, [
      {
        integration: "vercel",
        productId: "acme",
        reason: "to check where Acme sends buyers who paid",
        type: "integration",
      },
    ]);
    assert.deepEqual(hostsAsked, []);
    assert.deepEqual(stripe, []);
  });

  it("signs the bet, the delivery and the landing page in that order, and sends Stripe all three", async () => {
    const { ctx, asked, stripe } = landingRun();
    const bet = revenueBet();
    const action = `payment link "Pro plan" at $9.00 on acme for bet ${bet.id} delivering "A thank-you email" then send buyers to ${UNLOCK} and email each buyer how to get it`;

    const call = {
      ...PAID_PAGE,
      afterPaymentUrl: UNLOCK,
      bet: bet.id,
      delivery: "A thank-you email",
    };

    const held = await answerText(ctx, "create_payment_link", call);
    assert.ok(held.includes(`Held for the founder's sign-off on "${action}".`));
    assert.deepEqual(asked, [{ command: action, rule: "payments", type: "approval" }]);
    assert.equal(stripe.length, 0);

    store.grantApproval(ctx.run.taskId, action);
    assert.match(
      await answerText(ctx, "create_payment_link", call),
      /The founder gets a card for each paid checkout, with the buyer's email and your delivery\./u,
    );
    assert.partialDeepStrictEqual(stripe[1]?.form, {
      "after_completion[redirect][url]": `${UNLOCK}?session_id={CHECKOUT_SESSION_ID}`,
      "after_completion[type]": "redirect",
      "metadata[bet]": bet.id,
      "metadata[delivery]": "A thank-you email",
    });
  });

  it("leaves a Vercel card when Vercel turns the token away while checking the landing page", async () => {
    const { ctx, asked, stripe } = landingRun();

    const refused: RunContext = {
      ...ctx,
      productionHosts: () => Promise.resolve({ kind: "refused" }),
    };

    assert.match(
      await answerText(refused, "create_payment_link", { ...PAID_PAGE, afterPaymentUrl: UNLOCK }),
      /Vercel turned IdleBiz's token away/u,
    );
    assert.deepEqual(asked, [
      {
        integration: "vercel",
        productId: "acme",
        reason: "Vercel turned IdleBiz's token away while checking Acme's domains",
        type: "integration",
      },
    ]);
    assert.deepEqual(stripe, []);
  });

  it("asks again later when Vercel cannot say where the landing page is served", async () => {
    const { ctx, asked, stripe } = landingRun();

    const unreachable: RunContext = {
      ...ctx,
      productionHosts: () => Promise.resolve({ kind: "unreachable", reason: "timed out" }),
    };

    assert.equal(
      await answerText(unreachable, "create_payment_link", {
        ...PAID_PAGE,
        afterPaymentUrl: UNLOCK,
      }),
      "Vercel could not say where Acme is served (timed out); try again.",
    );
    assert.deepEqual(asked, []);
    assert.deepEqual(stripe, []);
  });

  it("refuses a link that says nothing of how a buyer gets what they paid for", async () => {
    const { ctx, asked, stripe } = chargingRun();
    assert.match(
      await answerText(ctx, "create_payment_link", PAID_PAGE),
      /^Nothing says how a buyer gets what they pay for/u,
    );
    assert.deepEqual(asked, []);
    assert.deepEqual(stripe, []);
  });

  it("refuses a landing page that would not let a buyer in, before the founder is asked", async () => {
    const { ctx, asked, stripe } = landingRun();
    const tried: string[] = [];

    answerFetch((url: string) => {
      tried.push(url);

      return new Response(null, { status: 404 });
    });

    const answer = await answerText(ctx, "create_payment_link", {
      ...PAID_PAGE,
      afterPaymentUrl: UNLOCK,
    });

    assert.ok(answer.startsWith(`${UNLOCK} would not let a buyer in`));
    assert.ok(answer.includes("it answers 404"));
    assert.deepEqual(tried, [`${UNLOCK}?session_id=cs_live_idlebizcheck`]);
    assert.deepEqual(asked, []);
    assert.deepEqual(stripe, []);
  });

  describe("sold by subscription", () => {
    const MONTHLY = { ...LINK, every: "month" };
    const MONTHLY_ACTION = `payment link "Pro plan" at $9.00 every month on acme${DELIVERED}`;
    const PORTAL = "https://billing.stripe.com/p/login/acme";

    const portals = (kept: readonly JsonValue[]) => {
      const sent: { endpoint: string; form: Record<string, string> }[] = [];
      answerFetch((url: string, init: RequestInit) => {
        const endpoint = new URL(url).pathname;

        if (init.method !== "POST") {
          return Response.json({ data: kept, has_more: false });
        }

        const form = Object.fromEntries(new URLSearchParams(z.string().parse(init.body)));
        sent.push({ endpoint, form });

        if (endpoint === "/v1/billing_portal/configurations") {
          return Response.json({ active: true, id: "bpc_1", login_page: { url: PORTAL } });
        }

        return Response.json(
          endpoint === "/v1/prices" ? { id: "price_1" } : { id: "plink_pro", url: PAID_URL },
        );
      });

      return sent;
    };

    it("prices each period, tags the subscription, and makes the page subscribers cancel on", async () => {
      const { ctx } = chargingRun();
      const sent = portals([]);
      store.grantApproval(ctx.run.taskId, MONTHLY_ACTION);
      const answer = await answerText(ctx, "create_payment_link", MONTHLY);

      assert.ok(answer.startsWith('Created a payment link for "Pro plan" at $9.00 every month'));
      assert.ok(answer.includes("each paid checkout and each renewal"));
      assert.ok(answer.includes(`change their card or cancel at ${PORTAL}`));
      assert.partialDeepStrictEqual(sent, [
        {
          endpoint: "/v1/billing_portal/configurations",
          form: {
            "features[subscription_cancel][enabled]": "true",
            "login_page[enabled]": "true",
          },
        },
        { endpoint: "/v1/prices", form: { "recurring[interval]": "month", unit_amount: "900" } },
        {
          endpoint: "/v1/payment_links",
          form: { "metadata[product]": "acme", "subscription_data[metadata][product]": "acme" },
        },
      ]);
      assert.ok(
        !Object.keys(sent[2]?.form ?? {}).some((field) => field.startsWith("payment_intent_data")),
      );
      assert.deepEqual(store.getChargeLink("plink_pro")?.subscription, {
        every: "month",
        manageUrl: PORTAL,
        priceId: "price_1",
      });
    });

    it("sends subscribers to the page it made before, never one the founder made for other business", async () => {
      const { ctx } = chargingRun();
      const own = "https://billing.stripe.com/p/login/own";

      const sent = portals([
        { active: true, id: "bpc_theirs", login_page: { url: PORTAL }, metadata: {} },
        {
          active: true,
          id: "bpc_own",
          login_page: { url: own },
          metadata: { idlebiz: "subscribers" },
        },
      ]);

      store.grantApproval(ctx.run.taskId, MONTHLY_ACTION);
      await answerText(ctx, "create_payment_link", MONTHLY);

      assert.deepEqual(
        sent.map(({ endpoint }) => endpoint),
        ["/v1/prices", "/v1/payment_links"],
      );
      assert.equal(store.getChargeLink("plink_pro")?.subscription?.manageUrl, own);
    });

    it("leaves a Stripe card, not a sign-off, for a key that cannot sell one", async () => {
      const run = chargingRun();

      const ctx: RunContext = {
        ...run.ctx,
        stripeAccess: (_key, need) =>
          Promise.resolve(
            need === "subscription"
              ? { kind: "refused", reason: "lacks rak_subscription_read" }
              : { kind: "granted" },
          ),
      };

      const answer = await answerText(ctx, "create_payment_link", MONTHLY);
      assert.ok(answer.includes("Stripe won't let IdleBiz's key sell subscriptions"));
      assert.partialDeepStrictEqual(run.asked, [{ integration: "stripe", type: "integration" }]);
      assert.deepEqual(run.stripe, []);
    });
  });

  it("answers with Stripe's own reason when it makes no link", async () => {
    const { ctx } = chargingRun();
    answerFetch(() =>
      Promise.resolve(
        Response.json(
          { error: { message: "Your account cannot currently make live charges." } },
          { status: 400 },
        ),
      ),
    );
    store.grantApproval(ctx.run.taskId, ACTION);
    assert.equal(
      await answerText(ctx, "create_payment_link", LINK),
      "Stripe made no payment link: Your account cannot currently make live charges.",
    );
  });
});

describe("read_orders", () => {
  const paid = {
    collectedCents: 3599,
    email: "ada@example.com",
    livemode: true,
    paymentIntent: "pi_1",
    productId: "acme",
  };

  it("lists the product's orders newest first, with who to ship to and where each stands", async () => {
    const { ctx } = runAs("priya");
    store.recordListing({
      betId: null,
      costCents: 1820,
      createdAt: 1,
      id: "launch-tee",
      livemode: true,
      name: "Launch tee",
      paymentLink: { id: "plink_1", state: { kind: "selling" }, url: LISTED_URL },
      placements: [
        { fileUrl: LISTED_URL, placement: "front", sha256: DESIGN_SHA, technique: "dtg" },
      ],
      priceCents: 2800,
      productId: "acme",
      shippingCents: 799,
      variants: [{ id: 4013, label: "Black / M" }],
    });
    store.recordOrder({
      ...paid,
      costCents: 2410,
      createdAt: Date.UTC(2026, 8, 20),
      id: "order-ada",
      kind: "sale",
      listingId: "launch-tee",
      printfulStatus: "pending",
      quantity: 1,
      recipient: {
        address1: "1 Main St",
        address2: null,
        city: "Springfield",
        countryCode: "US",
        name: "Ada Buyer",
        phone: null,
        stateCode: "IL",
        zip: "62701",
      },
      sessionId: "cs_ada",
      stage: { kind: "confirmed", printfulId: 9001 },
      variant: { id: 4013, label: "Black / M" },
    });
    store.recordOrder({
      ...paid,
      createdAt: Date.UTC(2026, 8, 21),
      email: "bo@example.com",
      id: "order-bo",
      kind: "unreadable",
      listingId: "launch-tee",
      sessionId: "cs_bo",
      why: "Stripe's checkout carries no whole US shipping address",
    });
    store.recordOrder({
      ...paid,
      collectedCents: 900,
      createdAt: Date.UTC(2026, 8, 22),
      delivery: "Email the PDF at memos/acme.pdf",
      email: "cy@example.com",
      id: "order-cy",
      kind: "link",
      name: "Acme teardown",
      sessionId: "cs_cy",
    });

    assert.equal(
      await answerText({ ...ctx, run: { ...ctx.run, productId: "acme" } }, "read_orders", {}),
      [
        "Acme's paid orders, newest first (3 of 3):",
        "- 2026-09-22 · Acme teardown · paid $9.00 · the founder delivers it: Email the PDF at memos/acme.pdf",
        "  cy@example.com",
        "- 2026-09-21 · Launch tee · paid $35.99 · not sent to Printful: Stripe's checkout carries no whole US shipping address; the founder handles it",
        "  bo@example.com",
        "- 2026-09-20 · Launch tee (Black / M) × 1 · paid $35.99 · at Printful (order 9001): pending",
        "  Ada Buyer, ada@example.com",
        "  1 Main St, Springfield, IL 62701, US",
      ].join("\n"),
    );
  });

  it("says whether a link's buyer was mailed, their own way in, and where a subscription stands", async () => {
    const { ctx } = runAs("priya");

    const bought = {
      ...paid,
      access: "https://play.acme.dev/unlock?session_id=cs_1",
      collectedCents: 900,
      delivery: null,
      kind: "link",
      name: "Pro plan",
    } as const;

    const subscription = {
      endsAt: null,
      handedOver: false,
      id: "sub_1",
      linkId: "plink_pro",
      status: "past_due",
    };

    store.recordOrder({
      ...bought,
      createdAt: Date.UTC(2026, 8, 22),
      id: "order-1",
      mail: { at: Date.UTC(2026, 8, 22), kind: "sent" },
      sessionId: "cs_1",
      subscription,
    });
    store.recordOrder({
      ...bought,
      createdAt: Date.UTC(2026, 8, 21),
      id: "order-2",
      mail: { kind: "due", opened: false, tries: 0 },
      sessionId: "cs_2",
      subscription: { ...subscription, endsAt: Date.UTC(2026, 8, 30), status: "canceled" },
    });

    const said = await answerText(ctx, "read_orders", { product: "acme" });
    assert.ok(
      said.includes(
        "paid through a payment link; subscription past_due; mailed how to get it 2026-09-22\n  ada@example.com\n  Their own way in, for them alone: https://play.acme.dev/unlock?session_id=cs_1",
      ),
    );
    assert.ok(
      said.includes("subscription cancelled, ended 2026-09-30; not mailed how to get it yet"),
    );
  });

  it("says when a product has sold nothing yet", async () => {
    const { ctx } = runAs("priya");
    assert.equal(
      await answerText(ctx, "read_orders", { product: "acme" }),
      "Acme has no paid orders yet.",
    );
  });

  it("says which of a retired product's links no longer sell", async () => {
    const { ctx } = runAs("priya");
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    const sideLink = { ...PRO_LINK, productId: side.id };
    store.recordChargeLink(sideLink);
    store.recordOrder({
      ...paid,
      collectedCents: 900,
      createdAt: Date.UTC(2026, 8, 22),
      delivery: null,
      id: "order-cy",
      kind: "link",
      name: "Pro plan",
      productId: side.id,
      sessionId: "cs_cy",
    });
    store.killProduct(side.id, "dud", null);
    store.setLinkState(
      { kind: "charge", link: sideLink },
      {
        at: Date.UTC(2026, 8, 23),
        by: "idlebiz",
        kind: "switched-off",
      },
    );

    assert.equal(
      await answerText(ctx, "read_orders", { product: side.id }),
      [
        `${side.id}'s paid orders, newest first (1 of 1):`,
        "- 2026-09-22 · Pro plan · paid $9.00 · paid through a payment link",
        "  ada@example.com",
        "Its payment links:",
        `- "Pro plan" ${PAID_URL} is switched off at Stripe 2026-09-23, when its product retired, so it takes no new money`,
      ].join("\n"),
    );
  });

  it("says where a retired product's links stand though it sold nothing, the founder's own switch-off too", async () => {
    const { ctx } = runAs("priya");
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    const sideLink = { ...PRO_LINK, productId: side.id };
    store.recordChargeLink(sideLink);
    store.recordChargeLink({
      ...PRO_LINK,
      id: "plink_next",
      name: "Next plan",
      productId: side.id,
      url: "https://buy.stripe.com/next",
    });
    store.killProduct(side.id, "dud", null);
    store.setLinkState(
      { kind: "charge", link: sideLink },
      {
        at: Date.UTC(2026, 8, 23),
        by: "founder",
        kind: "switched-off",
      },
    );

    assert.equal(
      await answerText(ctx, "read_orders", { product: side.id }),
      [
        `${side.id} has no paid orders yet.`,
        "Its payment links:",
        `- "Pro plan" ${PAID_URL} is switched off by hand in Stripe's dashboard 2026-09-23, the founder says, so it takes no new money`,
        '- "Next plan" https://buy.stripe.com/next is not switched off yet: IdleBiz switches it off at Stripe as soon as it can',
      ].join("\n"),
    );
  });
});
