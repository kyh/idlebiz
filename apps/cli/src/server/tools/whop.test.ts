import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import * as store from "../store/store.ts";
import { retireProduct } from "../company/actions.ts";
import { whopOfferFile } from "../paths.ts";
import { refuseWritesTo } from "../test-support/refused-writes.ts";
import { switchOffRetiredLinks } from "../stripe/retired-links.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";
import { freshSave } from "../test-support/save.ts";
import { answerText, revenueBet, runAs } from "../test-support/tools.ts";
import {
  GUIDE_OFFER,
  WHOP_ACCOUNT,
  WHOP_KEY,
  WHOP_URL,
  connectWhop,
  stockAfter,
} from "../test-support/whop.ts";
import type { OfferResult, WhopOfferer } from "../whop/offers.ts";
import type { RunContext } from "./define.ts";
import { callTool } from "./index.ts";

interceptNetwork();

const root = freshSave();

const PAGE = "# Start here";
const BOOK = "the whole book";
const shaOf = (text: string) => createHash("sha256").update(text).digest("hex");

const SALE = {
  amountUsd: 19,
  lessons: [{ files: ["guide/book.pdf"], page: "guide/start.md", title: "Start here" }],
  name: "The guide",
};

const action = (book = BOOK, price = "$19.00") =>
  `sell "The guide" at ${price} on Whop for acme, giving each buyer "Start here" (guide/start.md sha256:${shaOf(PAGE)}, guide/book.pdf sha256:${shaOf(book)})`;

const MADE = {
  kind: "made",
  productId: "prod_1",
  url: WHOP_URL,
  variantId: "plan_1",
} as const satisfies OfferResult;

const sellingRun = (result: OfferResult = MADE) => {
  const run = runAs("priya");
  const offers: Parameters<WhopOfferer>[0][] = [];
  const guide = path.join(store.getProduct("acme")?.workspaceDir ?? "", "guide");
  mkdirSync(guide, { recursive: true });
  writeFileSync(path.join(guide, "start.md"), PAGE);
  writeFileSync(path.join(guide, "book.pdf"), BOOK);

  const ctx: RunContext = {
    ...run.ctx,
    run: { ...run.ctx.run, productId: "acme" },
    sellOnWhop: (req) => {
      offers.push(req);

      return Promise.resolve(result);
    },
    whopMissing: () => Promise.resolve({ kind: "ok", value: [] }),
  };

  return { ...run, ctx, guide, offers };
};

const AS_MADE = { stock: 0, unlimited_stock: false, visibility: "hidden" };

const fakeStock = (
  refuse: (open: boolean) => boolean = () => false,
  stands = AS_MADE,
  meanwhile: (step: string) => Promise<void> = () => Promise.resolve(),
) => {
  const asked: string[] = [];

  answerFetch(async (url, init) => {
    assert.ok(url.endsWith("/variants/plan_1"));

    if (init.method !== "PATCH") {
      asked.push("read");
      await meanwhile("read");

      return Response.json(stands);
    }

    const open = z.string().parse(init.body).includes('"unlimited_stock":true');
    const step = open ? "open" : "close";
    asked.push(step);
    await meanwhile(step);

    return refuse(open)
      ? Response.json({ error: { message: "Whop says no" } }, { status: 422 })
      : stockAfter(init.body);
  });

  return asked;
};

const lacksPlans: RunContext["whopMissing"] = () =>
  Promise.resolve({ kind: "ok", value: ["plan:create"] });

const heldBy = async (ctx: RunContext) => {
  const { kind } = await callTool(ctx, "sell_on_whop", SALE);

  return kind === "held";
};

const madeWhileRetiring: WhopOfferer = async () => {
  await retireProduct("acme", "dud", null);

  return MADE;
};

describe("sell_on_whop", () => {
  it("asks for a Whop key while there is none", async () => {
    const { asked, ctx, offers } = sellingRun();
    assert.ok(await heldBy(ctx));
    assert.partialDeepStrictEqual(asked[0], { integration: "whop", type: "integration" });
    assert.deepEqual(offers, []);
  });

  it("asks for a key that can sell before spending a sign-off", async () => {
    connectWhop(root);
    const { asked, ctx } = sellingRun();
    await callTool({ ...ctx, whopMissing: lacksPlans }, "sell_on_whop", SALE);

    const [ask] = asked;
    assert.ok(ask?.type === "integration" && ask.reason.includes("it lacks plan:create"));
  });

  it("holds for a sign-off on the price and each file's bytes, then sells them", async () => {
    connectWhop(root);
    const { asked, ctx, offers } = sellingRun();
    assert.ok(await heldBy(ctx));
    assert.deepEqual(asked, [{ command: action(), rule: "payments", type: "approval" }]);

    store.grantApproval(ctx.run.taskId, action());
    const stock = fakeStock();
    const answer = await answerText(ctx, "sell_on_whop", SALE);
    assert.ok(answer.includes(WHOP_URL));
    assert.deepEqual(stock, ["open"]);

    const [offer] = offers;
    assert.partialDeepStrictEqual(offer, {
      affiliatePercent: null,
      cents: 1900,
      credential: { accountId: WHOP_ACCOUNT, key: WHOP_KEY },
      every: null,
    });
    assert.deepEqual(
      offer?.lessons.map(({ content, files }) => [content, files.map((f) => f.data.toString())]),
      [[PAGE, [BOOK]]],
    );
    const [kept] = store.listWhopOffers();
    assert.partialDeepStrictEqual(kept, {
      id: "plan_1",
      livemode: true,
      productId: "acme",
      whopProductId: "prod_1",
    });
  });

  it("holds again when a file changed since it was signed", async () => {
    connectWhop(root);
    const { ctx, guide, offers } = sellingRun();
    store.grantApproval(ctx.run.taskId, action());
    writeFileSync(path.join(guide, "book.pdf"), "another book");

    assert.ok(await heldBy(ctx));
    assert.deepEqual(offers, []);
  });

  it("refuses to sell a file that holds IdleBiz's own key", async () => {
    connectWhop(root);
    const { asked, ctx, guide } = sellingRun();
    writeFileSync(path.join(guide, "start.md"), `key: ${WHOP_KEY}`);

    const answer = await answerText(ctx, "sell_on_whop", SALE);
    assert.ok(answer.startsWith("guide/start.md holds the value of WHOP_API_KEY"));
    assert.deepEqual(asked, []);
  });

  it("names the bet, the period and the affiliates' share in what is signed", async () => {
    connectWhop(root);
    const { asked, ctx } = sellingRun();
    const bet = revenueBet();
    await callTool(ctx, "sell_on_whop", {
      ...SALE,
      affiliatePercent: 20,
      bet: bet.id,
      every: "month",
    });

    const [ask] = asked;
    assert.ok(
      ask?.type === "approval" &&
        ask.command.startsWith(
          `sell "The guide" at $19.00 every month on Whop for acme for bet ${bet.id}, paying affiliates 20% of each sale, giving`,
        ),
    );
  });

  it("does not put the same thing up twice", async () => {
    connectWhop(root);
    const { ctx, offers } = sellingRun();
    store.grantApproval(ctx.run.taskId, action());
    fakeStock();
    await callTool(ctx, "sell_on_whop", SALE);

    const stock = fakeStock();
    const again = await answerText(ctx, "sell_on_whop", SALE);
    assert.ok(again.includes(`already sells "The guide" at $19.00 on Whop: ${WHOP_URL}`));
    assert.equal(offers.length, 1);
    assert.deepEqual(stock, []);
  });

  it("opens one a quit left kept but never on sale, when asked for it again", async () => {
    connectWhop(root);
    const { ctx, offers } = sellingRun();
    store.recordWhopOffer({ ...GUIDE_OFFER, opened: false });
    const stock = fakeStock();

    const answer = await answerText(ctx, "sell_on_whop", SALE);
    assert.ok(answer.includes(`already sells "The guide" at $19.00 on Whop: ${WHOP_URL}`));
    assert.deepEqual(stock, ["read", "open"]);
    assert.deepEqual(offers, []);
    assert.equal(store.listWhopOffers()[0]?.opened, true);
  });

  for (const [during, asked] of [
    ["read", ["read", "close"]],
    ["open", ["read", "open", "close", "close"]],
  ] as const) {
    it(`leaves off sale one whose product retires during its ${during}`, async () => {
      connectWhop(root);
      const { ctx } = sellingRun();
      store.createProduct({ description: "the next idea", name: "Next" });
      store.recordWhopOffer({ ...GUIDE_OFFER, opened: false });

      const stock = fakeStock(
        () => false,
        AS_MADE,
        async (step) => {
          if (step === during) {
            await retireProduct("acme", "dud", null);
            await switchOffRetiredLinks();
          }
        },
      );

      const answer = await answerText(ctx, "sell_on_whop", SALE);
      assert.ok(answer.includes("switched off at Whop"));
      assert.deepEqual(stock, asked);
      assert.equal(store.listWhopOffers()[0]?.state.kind, "switched-off");
    });
  }

  it("leaves one the founder archived before it opened, and one already open, as they are", async () => {
    connectWhop(root);
    const { ctx } = sellingRun();
    store.recordWhopOffer({ ...GUIDE_OFFER, opened: false });

    const archived = fakeStock(() => false, {
      stock: 0,
      unlimited_stock: false,
      visibility: "archived",
    });

    const answer = await answerText(ctx, "sell_on_whop", SALE);
    assert.ok(answer.includes("ask the founder whether it should sell"));
    assert.deepEqual(archived, ["read"]);

    const open = fakeStock(() => false, {
      stock: 0,
      unlimited_stock: true,
      visibility: "visible",
    });

    await answerText(ctx, "sell_on_whop", SALE);
    assert.deepEqual(open, ["read"]);
    assert.equal(store.listWhopOffers()[0]?.opened, true);
  });

  it("opens nothing once the key is another account's", async () => {
    connectWhop(root);
    const { ctx } = sellingRun();
    store.grantApproval(ctx.run.taskId, action());
    const stock = fakeStock();

    const answer = await answerText(
      {
        ...ctx,
        sellOnWhop: () => {
          connectWhop(root, "biz_other");

          return Promise.resolve(MADE);
        },
      },
      "sell_on_whop",
      SALE,
    );

    assert.ok(answer.startsWith("Nothing is for sale: the founder changed the Whop key"));
    assert.deepEqual(stock, []);
    assert.deepEqual(store.listWhopOffers(), []);
  });

  it("keeps nothing Whop did not make, naming what is left there", async () => {
    connectWhop(root);
    const { ctx } = sellingRun({ kind: "failed", left: "prod_1", reason: "price too low" });
    store.grantApproval(ctx.run.taskId, action());

    const answer = await answerText(ctx, "sell_on_whop", SALE);
    assert.ok(answer.includes("price too low"));
    assert.ok(answer.includes("delete prod_1"));
    assert.deepEqual(store.listWhopOffers(), []);
  });

  it("switches off at once what Whop made while the product retired", async () => {
    connectWhop(root);
    const { ctx } = sellingRun();
    store.createProduct({ description: "the next idea", name: "Next" });
    store.grantApproval(ctx.run.taskId, action());
    const stock = fakeStock();

    const answer = await answerText(
      { ...ctx, sellOnWhop: madeWhileRetiring },
      "sell_on_whop",
      SALE,
    );

    assert.ok(answer.includes("switched off at Whop"));
    assert.equal(store.listWhopOffers()[0]?.state.kind, "switched-off");
    assert.deepEqual(stock, ["close"]);
  });

  it("opens nothing its save does not hold", async () => {
    connectWhop(root);
    const { ctx } = sellingRun();
    store.grantApproval(ctx.run.taskId, action());
    const stock = fakeStock();
    const undo = refuseWritesTo(whopOfferFile("plan_1"));

    const answer = await answerText(ctx, "sell_on_whop", SALE);
    undo();
    assert.ok(answer.startsWith("Nothing is for sale: IdleBiz could not save the offer"));
    assert.deepEqual(stock, []);
    assert.deepEqual(store.listWhopOffers(), []);
  });

  it("closes what Whop would not open, and says so", async () => {
    connectWhop(root);
    const { ctx } = sellingRun();
    store.grantApproval(ctx.run.taskId, action());
    const stock = fakeStock((open) => open);

    const answer = await answerText(ctx, "sell_on_whop", SALE);
    assert.ok(answer.startsWith("Nothing is for sale: Whop would not open the offer"));
    assert.deepEqual(stock, ["open", "close"]);
    assert.equal(store.listWhopOffers()[0]?.state.kind, "switched-off");
  });

  it("keeps counting one that may have gone on sale", async () => {
    connectWhop(root);
    const { ctx } = sellingRun();
    store.grantApproval(ctx.run.taskId, action());
    fakeStock(() => true);

    const answer = await answerText(ctx, "sell_on_whop", SALE);
    assert.ok(answer.includes(`open ${WHOP_URL} to see whether it can be bought`));
    assert.equal(store.listWhopOffers()[0]?.state.kind, "selling");
  });
});
