import { z } from "zod";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { ChargeLink, Listing } from "./link-record.ts";
import type { Sale } from "../orders/order.ts";
import * as store from "../store/store.ts";
import { taskFile } from "../paths.ts";
import { retireProduct } from "../company/actions.ts";
import { raiseOrderCard, settleOrderCard } from "../orders/card.ts";
import { switchOffRetiredLinks } from "./retired-links.ts";
import { switchOffBeforeReset } from "./reset-links.ts";
import { foundAcme, freshSave } from "../test-support/save.ts";
import { fileVault, keychainVault } from "../test-support/vault.ts";
import { setSecret, vaultFile } from "../vault/vault.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";

interceptNetwork();

const root = freshSave();

beforeEach(() => {
  fileVault();
});

const TEE = "plink_tee";
const PRO = "plink_pro";
const SANDBOX = "plink_sandbox";

type Answer = "off" | "refused" | "busy" | "down";

interface StripeSetup {
  answers?: Partial<Record<string, Answer>>;
}

interface SwitchOff {
  id: string;
  auth: string | null;
  form: Record<string, string>;
}

const fakeStripe = ({ answers = {} }: StripeSetup = {}) => {
  const switchOffs: SwitchOff[] = [];
  const world = { switchOffs };
  answerFetch((url: string, init?: RequestInit) => {
    const { host, pathname } = new URL(url);
    const id = /^\/v1\/payment_links\/(?<id>\w+)$/u.exec(pathname)?.groups?.id;

    if (host !== "api.stripe.com" || id === undefined || init?.method !== "POST") {
      return Promise.reject(new Error(`unexpected call to ${url}`));
    }

    world.switchOffs.push({
      auth: new Headers(init.headers).get("Authorization"),
      form: Object.fromEntries(new URLSearchParams(z.string().catch("").parse(init.body))),
      id,
    });
    const answer = answers[id] ?? "off";

    if (answer === "down") {
      return Promise.reject(new TypeError("fetch failed"));
    }

    if (answer === "busy") {
      return Promise.resolve(
        Response.json({ error: { message: "Too many requests" } }, { status: 429 }),
      );
    }

    return Promise.resolve(
      answer === "refused"
        ? Response.json({ error: { message: `No such payment_link: '${id}'` } }, { status: 404 })
        : Response.json({ active: false, id }),
    );
  });

  return world;
};

const saveKey = (key: string | null) => {
  writeFileSync(vaultFile(), JSON.stringify(key === null ? {} : { STRIPE_SECRET_KEY: key }));
};

const listingOn = (productId: string) =>
  ({
    betId: null,
    costCents: 1820,
    createdAt: 1,
    id: "launch-tee",
    livemode: true,
    name: "Launch tee",
    paymentLink: { id: TEE, state: { kind: "selling" }, url: "https://buy.stripe.com/tee" },
    placements: [
      {
        fileUrl: "https://acme.vercel.app/tee.png",
        placement: "front",
        sha256: "a".repeat(64),
        technique: "dtg",
      },
    ],
    priceCents: 2800,
    productId,
    shippingCents: 799,
    variants: [{ id: 4012, label: "Black / S" }],
  }) satisfies Listing;

const chargeLinkOn = (productId: string, id: string, livemode = true) =>
  ({
    betId: null,
    cents: 900,
    createdAt: 2,
    delivery: null,
    id,
    livemode,
    name: livemode ? "Pro plan" : "Sandbox plan",
    productId,
    state: { kind: "selling" },
    url: `https://buy.stripe.com/${id}`,
  }) satisfies ChargeLink;

const openShop = () => {
  foundAcme([], { businessType: "ecommerce", mission: "sell tees" });
  const side = store.createProduct({ description: "a side bet", name: "Side" });
  store.recordListing(listingOn(side.id));
  store.recordChargeLink(chargeLinkOn(side.id, PRO));
  saveKey("rk_live_founder");

  return { side };
};

const cards = () =>
  store
    .listOpenTasks()
    .flatMap((t) => (t.origin === "order" && t.state.kind === "blocked" ? [t] : []))
    .toSorted((a, b) => a.title.localeCompare(b.title));

const cardAbout = (orderId: string) => {
  const card = cards().find((t) => t.subject.kind === "order" && t.subject.orderId === orderId);

  if (!card) {
    throw new Error(`order ${orderId} must have had a card`);
  }

  return card;
};

const SETTLE = { action: "Settle it", draft: null, instructions: "", type: "action" } as const;

const owed = (id: string, trouble: string) => {
  store.raiseOrderCard({ kind: "order", orderId: id, trouble }, `Order ${id}: ${trouble}`, SETTLE);

  return `cs_${id}`;
};

const statesOf = () =>
  Object.fromEntries(store.paymentLinks().map(({ link }) => [link.id, link.state.kind]));

const roomSays = () => store.recentTeamMessages(50).map((m) => m.text);

describe("retiring a product", () => {
  it("switches off every payment link it sells through with the founder's key, and says so", async () => {
    const { side } = openShop();
    const stripe = fakeStripe();

    await retireProduct(side.id, "dud", null);

    assert.deepEqual(stripe.switchOffs, [
      { auth: "Bearer rk_live_founder", form: { active: "false" }, id: TEE },
      { auth: "Bearer rk_live_founder", form: { active: "false" }, id: PRO },
    ]);
    assert.deepEqual(statesOf(), { [PRO]: "switched-off", [TEE]: "switched-off" });
    assert.deepEqual(cards(), []);
    assert.ok(
      new Set(roomSays()).isSupersetOf(
        new Set([
          `🔌 Switched off "Launch tee", a payment link of retired ${side.id}: it takes no new money.`,
          `🔌 Switched off "Pro plan", a payment link of retired ${side.id}: it takes no new money.`,
        ]),
      ),
    );

    store.initStore();
    await switchOffRetiredLinks();

    assert.deepEqual(statesOf(), { [PRO]: "switched-off", [TEE]: "switched-off" });
    assert.equal(stripe.switchOffs.length, 2);
  });

  it("leaves a live product's links selling", async () => {
    const { side } = openShop();
    const next = store.createProduct({ description: "the next idea", name: "Next" });
    store.recordChargeLink(chargeLinkOn(next.id, "plink_next"));
    const stripe = fakeStripe();

    await retireProduct(side.id, "dud", null);

    assert.deepEqual(
      stripe.switchOffs.map((s) => s.id),
      [TEE, PRO],
    );
    assert.partialDeepStrictEqual(statesOf(), { plink_next: "selling" });
  });

  it("hands the founder one card for each link Stripe refused to switch off, and switches off the rest", async () => {
    const { side } = openShop();
    const stripe = fakeStripe({ answers: { [PRO]: "refused" } });

    const retired = await retireProduct(side.id, "dud", null);

    assert.equal(retired.id, side.id);
    assert.equal(store.getProduct(side.id), null);
    assert.deepEqual(statesOf(), { [PRO]: "left-on", [TEE]: "switched-off" });
    assert.deepEqual(
      cards().map((c) => c.title),
      [`Switch off payment link ${PRO}`],
    );
    const [refused] = cards();
    assert.partialDeepStrictEqual(refused?.state, {
      ask: {
        action: `Switch off "Pro plan" (https://buy.stripe.com/${PRO}), a payment link of retired ${side.id}, in Stripe's dashboard`,
        type: "action",
      },
    });
    assert.ok(JSON.stringify(refused?.state).includes(`No such payment_link: '${PRO}'`));

    await switchOffRetiredLinks();

    assert.equal(stripe.switchOffs.length, 2);
    assert.equal(cards().length, 1);
  });

  it("asks again each sweep while Stripe is busy or out of reach, and cards the founder only once it keeps not answering", async () => {
    const { side } = openShop();
    const stripe = fakeStripe({ answers: { [PRO]: "down", [TEE]: "busy" } });

    await retireProduct(side.id, "dud", null);

    assert.deepEqual(statesOf(), { [PRO]: "retrying", [TEE]: "retrying" });
    assert.deepEqual(cards(), []);

    const later = fakeStripe({ answers: { [PRO]: "down" } });
    await switchOffRetiredLinks();

    assert.deepEqual(statesOf(), { [PRO]: "retrying", [TEE]: "switched-off" });
    assert.deepEqual(store.paymentLinks().find((l) => l.link.id === PRO)?.link.state, {
      kind: "retrying",
      tries: 2,
      why: "fetch failed",
    });

    for (let sweep = 3; sweep <= 10; sweep += 1) {
      await switchOffRetiredLinks();
    }

    assert.equal(stripe.switchOffs.length, 2);
    assert.deepEqual(
      later.switchOffs.map((s) => s.id),
      [TEE, ...Array.from({ length: 9 }, () => PRO)],
    );
    assert.deepEqual(statesOf(), { [PRO]: "left-on", [TEE]: "switched-off" });
    assert.deepEqual(
      cards().map((c) => c.title),
      [`Switch off payment link ${PRO}`],
    );
    assert.ok(
      JSON.stringify(cards()[0]?.state).includes("Stripe did not answer 10 times (fetch failed)"),
    );
  });

  it("records a link the founder switched off by hand once they press Done on its card", async () => {
    const { side } = openShop();
    fakeStripe({ answers: { [PRO]: "refused", [TEE]: "refused" } });
    await retireProduct(side.id, "dud", null);
    const [pro, tee] = cards();

    settleOrderCard(pro?.id ?? "", { kind: "done", note: "" });
    settleOrderCard(tee?.id ?? "", { kind: "cant", reason: "no dashboard access" });

    assert.partialDeepStrictEqual(store.paymentLinks().find((l) => l.link.id === PRO)?.link.state, {
      by: "founder",
      kind: "switched-off",
    });
    assert.partialDeepStrictEqual(statesOf(), { [TEE]: "left-on" });
  });

  it("switches off nothing for a live product whose PRODUCT.md boot could not read", async () => {
    const { side } = openShop();
    writeFileSync(path.join(root, "company", "products", side.id, "PRODUCT.md"), "not a product");
    store.initStore();
    const stripe = fakeStripe();

    await switchOffRetiredLinks();

    assert.equal(store.loadReport().skipped.length, 1);
    assert.partialDeepStrictEqual(store.loadReport().skipped, [{ kind: "product" }]);
    assert.equal(store.getProduct(side.id), null);
    assert.deepEqual(stripe.switchOffs, []);
    assert.deepEqual(statesOf(), { [PRO]: "selling", [TEE]: "selling" });
    assert.deepEqual(cards(), []);
  });

  it("waits for a saved key this launch cannot open, rather than hand its links over as keyless", async () => {
    const { side } = openShop();
    keychainVault({ refused: ["STRIPE_SECRET_KEY"] });
    const stripe = fakeStripe();

    await retireProduct(side.id, "dud", null);

    assert.deepEqual(stripe.switchOffs, []);
    assert.deepEqual(statesOf(), { [PRO]: "selling", [TEE]: "selling" });
    assert.deepEqual(cards(), []);

    await setSecret("STRIPE_SECRET_KEY", "rk_live_founder");
    await switchOffRetiredLinks();

    assert.deepEqual(statesOf(), { [PRO]: "switched-off", [TEE]: "switched-off" });
  });

  it("retires without a Stripe key, carding each live link and telling the room of a test one", async () => {
    const { side } = openShop();
    store.recordChargeLink(chargeLinkOn(side.id, SANDBOX, false));
    saveKey(null);
    const stripe = fakeStripe();

    await retireProduct(side.id, "dud", null);

    assert.equal(store.getProduct(side.id), null);
    assert.deepEqual(stripe.switchOffs, []);
    assert.deepEqual(statesOf(), { [PRO]: "left-on", [SANDBOX]: "left-on", [TEE]: "left-on" });
    assert.deepEqual(
      cards().map((c) => c.title),
      [`Switch off payment link ${PRO}`, `Switch off payment link ${TEE}`],
    );
    assert.ok(
      JSON.stringify(cards().find((c) => c.title.endsWith(TEE))?.state).includes(
        "each order paid through it still goes to Printful",
      ),
    );
    assert.ok(
      roomSays().includes(
        `🧪 Test payment link "Sandbox plan" (https://buy.stripe.com/${SANDBOX}) of retired ${side.id} stays on: IdleBiz has no Stripe key.`,
      ),
    );
  });

  it("finishes after a restart what a quit cut short, and asks Stripe nothing once it is done", async () => {
    const { side } = openShop();
    store.killProduct(side.id, "dud", null);
    store.initStore();
    const stripe = fakeStripe();

    await switchOffRetiredLinks();
    await switchOffRetiredLinks();

    assert.deepEqual(
      stripe.switchOffs.map((s) => s.id),
      [TEE, PRO],
    );
    assert.deepEqual(statesOf(), { [PRO]: "switched-off", [TEE]: "switched-off" });
  });

  it("asks Stripe about a link once even when a pulse sweeps while the retirement does", async () => {
    const { side } = openShop();
    const stripe = fakeStripe();

    await Promise.all([retireProduct(side.id, "dud", null), switchOffRetiredLinks()]);

    assert.deepEqual(
      stripe.switchOffs.map((s) => s.id),
      [TEE, PRO],
    );
  });
});

const teeOrder = (productId: string, id: string, stage: Sale["stage"]) =>
  ({
    collectedCents: 3599,
    costCents: null,
    createdAt: 3,
    email: "buyer@example.com",
    id,
    kind: "sale",
    listingId: "launch-tee",
    livemode: true,
    paymentIntent: null,
    printfulStatus: null,
    productId,
    quantity: 1,
    recipient: {
      address1: "1 Main St",
      address2: null,
      city: "Springfield",
      countryCode: "US",
      name: "Pat Buyer",
      phone: null,
      stateCode: "IL",
      zip: "62701",
    },
    sessionId: `cs_${id}`,
    stage,
    variant: { id: 4012, label: "Black / S" },
  }) satisfies Sale;

describe("resetting the company", () => {
  it("switches off every live link still taking money, so nothing charges once the save is gone", async () => {
    const { side } = openShop();
    store.recordChargeLink(chargeLinkOn(side.id, SANDBOX, false));
    const stripe = fakeStripe();

    assert.equal(await switchOffBeforeReset(), null);

    assert.deepEqual(
      stripe.switchOffs.map((s) => s.id),
      [TEE, PRO],
    );
    assert.equal(
      stripe.switchOffs.every((s) => s.auth === "Bearer rk_live_founder"),
      true,
    );
  });

  it("names each link it could not switch off and each paid print not yet at Printful", async () => {
    const { side } = openShop();
    store.recordOrder(teeOrder(side.id, "order-received", { kind: "received", tries: 0 }));
    store.recordOrder(teeOrder(side.id, "order-sent", { kind: "confirmed", printfulId: 7 }));
    const stripe = fakeStripe({ answers: { [PRO]: "refused" } });

    const left = await switchOffBeforeReset();

    assert.deepEqual(
      stripe.switchOffs.map((s) => s.id),
      [TEE, PRO],
    );
    assert.ok(left?.includes(`https://buy.stripe.com/${PRO}`));
    assert.ok(!left?.includes("https://buy.stripe.com/tee"));
    assert.ok(left?.includes("Pat Buyer"));
    assert.ok(!left?.includes("order-sent"));
  });

  it("names each paid order whose card still waits on the founder, and none they settled", async () => {
    const { side } = openShop();

    const paid = {
      collectedCents: 900,
      createdAt: 3,
      livemode: true,
      paymentIntent: null,
      productId: side.id,
    };

    const delivery = "Email the buyer the PDF";
    store.recordOrder({
      ...paid,
      delivery,
      email: "reader@example.com",
      id: "guide-owed",
      kind: "link",
      name: "Guide",
      sessionId: owed("guide-owed", "deliver it"),
    });
    store.recordOrder({
      ...paid,
      email: null,
      id: "tee-noaddress",
      kind: "unreadable",
      listingId: "launch-tee",
      sessionId: owed("tee-noaddress", "IdleBiz cannot send it"),
      why: "it has no shipping address",
    });
    const settled = owed("guide-sent", "deliver it");
    store.recordOrder({
      ...paid,
      delivery,
      email: "done@example.com",
      id: "guide-sent",
      kind: "link",
      name: "Guide",
      sessionId: settled,
    });
    settleOrderCard(cardAbout("guide-sent").id, { kind: "done", note: "" });
    fakeStripe();

    const left = await switchOffBeforeReset();

    assert.ok(left?.includes("cs_guide-owed"));
    assert.ok(left?.includes("reader@example.com"));
    assert.ok(left?.includes(delivery));
    assert.ok(left?.includes("cs_tee-noaddress"));
    assert.ok(!left?.includes(settled));
  });

  it("names a held print only while its card still waits, never one the founder settled", async () => {
    const { side } = openShop();

    const hold = (id: string) => {
      store.recordOrder(
        teeOrder(side.id, id, { kind: "held", printfulId: 7, why: "Printful wants more" }),
      );
      const trouble = "Printful wants more than the buyer paid";
      store.raiseOrderCard(
        { kind: "order", orderId: id, trouble },
        `Order ${id}: ${trouble}`,
        SETTLE,
      );
    };

    hold("held-open");
    hold("heldover");
    settleOrderCard(cardAbout("heldover").id, { kind: "done", note: "refunded" });
    fakeStripe();

    const left = await switchOffBeforeReset();

    assert.ok(left?.includes("checkout cs_held-open"));
    assert.ok(!left?.includes("cs_heldover"));
  });

  it("names every live link for the founder to switch off when IdleBiz holds no key", async () => {
    openShop();
    saveKey(null);
    const stripe = fakeStripe();

    const left = await switchOffBeforeReset();

    assert.deepEqual(stripe.switchOffs, []);
    assert.ok(left?.includes("https://buy.stripe.com/tee"));
    assert.ok(left?.includes(`https://buy.stripe.com/${PRO}`));
  });
});

describe("an order card", () => {
  it("is known by what it is about, so a reworded title still records its Done and still warns a reset", async () => {
    const { side } = openShop();
    fakeStripe({ answers: { [PRO]: "refused" } });
    await retireProduct(side.id, "dud", null);
    store.recordOrder({
      collectedCents: 900,
      createdAt: 3,
      delivery: "Email the buyer the PDF",
      email: "reader@example.com",
      id: "guide-owed",
      kind: "link",
      livemode: true,
      name: "Guide",
      paymentIntent: null,
      productId: side.id,
      sessionId: "cs_guide-owed",
    });
    raiseOrderCard(
      { kind: "order", orderId: "guide-owed", trouble: "deliver it" },
      { action: "Send the buyer the guide", draft: null, instructions: "" },
    );

    for (const card of cards()) {
      const file = taskFile(card.id);
      const named = `name: ${JSON.stringify(card.title)}`;
      writeFileSync(
        file,
        readFileSync(file, "utf-8").replace(
          named,
          `name: ${JSON.stringify(`Reworded ${card.id}`)}`,
        ),
      );
    }

    store.initStore();
    assert.deepEqual(
      cards().map((c) => c.title.startsWith("Reworded ")),
      [true, true],
    );

    const left = cards().find((c) => c.subject.kind === "link-left-on");
    settleOrderCard(left?.id ?? "", { kind: "done", note: "" });

    assert.partialDeepStrictEqual(store.paymentLinks().find((l) => l.link.id === PRO)?.link.state, {
      by: "founder",
      kind: "switched-off",
    });

    fakeStripe();
    const warning = await switchOffBeforeReset();

    assert.ok(
      warning?.includes(`Reworded ${cardAbout("guide-owed").id}: "Guide", reader@example.com`),
    );
    assert.ok(warning?.includes("checkout cs_guide-owed"));
  });
});
