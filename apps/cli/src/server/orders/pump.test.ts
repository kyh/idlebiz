import { createHash } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { parseJson } from "@repo/domain/json";
import type { JsonValue } from "@repo/domain/json";
import type { CheckoutSession } from "../stripe/checkouts.ts";
import * as store from "../store/store.ts";
import { ordersDir, tasksDir } from "../paths.ts";
import { orderIdOf } from "./order.ts";
import { CHECKOUTS_READ_MS } from "./intake.ts";
import { pumpOrders } from "./pump.ts";
import { retireProduct } from "../company/actions.ts";
import { settleOrderCard } from "./card.ts";
import { refuseWritesUnder } from "../test-support/refused-writes.ts";
import { foundAcme, freshSave, hire } from "../test-support/save.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";

interceptNetwork();

const root = freshSave();

const NOW = 1_800_000_000_000;
const NOW_S = NOW / 1000;
const LISTED_AT = NOW - 86_400_000;
const LINK = "plink_tee";
const FILE_URL = "https://acme-site.vercel.app/print/tee-1.png";
const DESIGN = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7]);
const DESIGN_SHA = createHash("sha256").update(DESIGN).digest("hex");

const checkout = (id: string, over: Partial<CheckoutSession> = {}): CheckoutSession => ({
  amount_total: 3599,
  collected_information: {
    shipping_details: {
      address: {
        city: "Springfield",
        country: "US",
        line1: "1 Main St",
        line2: null,
        postal_code: "62701",
        state: "IL",
      },
      name: "Ada Buyer",
    },
  },
  created: NOW_S - 3600,
  currency: "usd",
  custom_fields: [{ dropdown: { value: "4013" }, key: "variant" }],
  customer_details: { email: "ada@example.com", phone: null },
  id,
  line_items: { data: [{ quantity: 1 }] },
  livemode: true,
  payment_intent: `pi_${id}`,
  payment_link: LINK,
  payment_status: "paid",
  status: "complete",
  ...over,
});

interface PrintfulOrder {
  id: number;
  external_id: string;
  status: string;
  body: JsonValue;
  pricingReads: number;
}

const CreatedSchema = z.object({ external_id: z.string() });

interface WorldSetup {
  sessions?: CheckoutSession[];
  totalUsd?: string;
  pricingReads?: number;
  design?: Uint8Array;
  lostConfirmations?: number;
  confirmedAs?: string;
  lostCreates?: number;
}

const notFound = () => Response.json({ code: 404 }, { status: 404 });

const fakeWorld = ({
  sessions = [],
  totalUsd = "24.10",
  pricingReads = 0,
  design = DESIGN,
  lostConfirmations = 0,
  confirmedAs = "pending",
  lostCreates = 0,
}: WorldSetup = {}) => {
  const checkoutReads: number[] = [];
  const switchedOff: string[] = [];
  const orders = new Map<number, PrintfulOrder>();

  const world = {
    beforeConfirm: (_order: PrintfulOrder) => {},
    chargesRefused: false,
    checkoutReads,
    confirmations: 0,
    creates: 0,
    discards: 0,
    endless: false,
    lostConfirmations,
    lostCreates,
    orders,
    paidWith: new Map<string, string>(),
    refunded: new Set<string>(),
    sessions,
    switchedOff,
  };

  const orderJson = (order: PrintfulOrder) => ({
    data: {
      costs:
        order.pricingReads <= 0
          ? { calculation_status: "done", currency: "USD", total: totalUsd }
          : { calculation_status: "calculating", currency: "USD", total: null },
      external_id: order.external_id,
      id: order.id,
      status: order.status,
    },
  });

  const charges = (intent: string) =>
    world.chargesRefused
      ? Response.json({ error: { message: "lacks rak_charge_read" } }, { status: 403 })
      : Response.json({
          data: [
            {
              amount_refunded: world.refunded.has(intent) ? 3599 : 0,
              disputed: false,
              paid: true,
              payment_method_details: { type: world.paidWith.get(intent) ?? "card" },
            },
          ],
        });

  const byExternalId = (ext: string) => [...orders.values()].find((o) => o.external_id === ext);

  const create = (init: RequestInit | undefined) => {
    const body = parseJson(z.string().parse(init?.body));
    const ext = CreatedSchema.parse(body).external_id;

    if (byExternalId(ext)) {
      return Response.json({ error: { message: "External ID already in use" } }, { status: 400 });
    }

    world.creates += 1;

    const order = {
      body,
      external_id: ext,
      id: 9000 + world.creates,
      pricingReads,
      status: "draft",
    };

    orders.set(order.id, order);

    if (world.lostCreates > 0) {
      world.lostCreates -= 1;

      return new Response(null, { status: 500 });
    }

    return Response.json(orderJson(order));
  };

  const confirm = (order: PrintfulOrder | undefined) => {
    if (order) {
      world.beforeConfirm(order);
    }

    if (order?.status !== "draft") {
      return Response.json({ code: 400 }, { status: 400 });
    }

    world.confirmations += 1;
    order.status = confirmedAs;

    if (world.lostConfirmations > 0) {
      world.lostConfirmations -= 1;

      return new Response(null, { status: 500 });
    }

    return Response.json(orderJson(order));
  };

  const read = (order: PrintfulOrder | undefined) => {
    if (!order) {
      return notFound();
    }

    const answer = orderJson(order);
    order.pricingReads -= 1;

    return Response.json(answer);
  };

  const printful = (pathname: string, init: RequestInit | undefined): Response => {
    const ext = /^\/v2\/orders\/@(?<ext>.+)$/u.exec(pathname)?.groups?.ext;

    if (ext !== undefined) {
      const found = byExternalId(ext);

      return found ? Response.json(orderJson(found)) : notFound();
    }

    if (pathname === "/v2/orders" && init?.method === "POST") {
      return create(init);
    }

    const confirming = /^\/v2\/orders\/(?<id>\d+)\/confirmation$/u.exec(pathname)?.groups?.id;

    if (confirming !== undefined) {
      return confirm(orders.get(Number(confirming)));
    }

    const id = Number(/^\/v2\/orders\/(?<id>\d+)$/u.exec(pathname)?.groups?.id);

    if (init?.method === "DELETE") {
      world.discards += 1;

      return orders.delete(id) ? new Response(null, { status: 204 }) : notFound();
    }

    return read(orders.get(id));
  };

  answerFetch((url: string, init?: RequestInit) => {
    const { host, pathname, searchParams } = new URL(url);
    const live = !new Headers(init?.headers).get("Authorization")?.includes("_test_");

    if (host === "api.stripe.com" && pathname === "/v1/checkout/sessions") {
      const after = Number(searchParams.get("created[gt]"));
      checkoutReads.push(after);

      const data = world.sessions.filter(
        (session) => session.created > after && session.livemode === live,
      );

      return Promise.resolve(Response.json({ data, has_more: world.endless }));
    }

    if (host === "api.stripe.com" && pathname === "/v1/charges") {
      return Promise.resolve(charges(searchParams.get("payment_intent") ?? ""));
    }

    const link = /^\/v1\/payment_links\/(?<id>\w+)$/u.exec(pathname)?.groups?.id;

    if (host === "api.stripe.com" && link !== undefined && init?.method === "POST") {
      switchedOff.push(link);

      return Promise.resolve(Response.json({ active: false, id: link }));
    }

    if (host === "acme-site.vercel.app") {
      return Promise.resolve(new Response(design, { headers: { "content-type": "image/png" } }));
    }

    return host === "api.printful.com"
      ? Promise.resolve(printful(pathname, init))
      : Promise.reject(new Error(`unexpected call to ${url}`));
  });

  return world;
};

const saveSecrets = (stripeKey = "rk_live_founder") => {
  writeFileSync(
    path.join(root, "vault.json"),
    JSON.stringify({ PRINTFUL_TOKEN: "pf_founder_token", STRIPE_SECRET_KEY: stripeKey }),
  );
  writeFileSync(
    path.join(root, "printful-store.json"),
    JSON.stringify({ id: 42, name: "Acme Prints" }),
  );
};

const openShop = (livemode = true) => {
  foundAcme([hire("Priya")], { businessType: "ecommerce", mission: "sell tees" });
  const productId = store.listProducts()[0]?.id ?? "";
  store.recordListing({
    betId: null,
    costCents: 1820,
    createdAt: LISTED_AT,
    id: "launch-tee",
    livemode,
    name: "Launch tee",
    paymentLink: { id: LINK, state: { kind: "selling" }, url: "https://buy.stripe.com/tee" },
    placements: [{ fileUrl: FILE_URL, placement: "front", sha256: DESIGN_SHA, technique: "dtg" }],
    priceCents: 2800,
    productId,
    shippingCents: 799,
    variants: [
      { id: 4012, label: "Black / S" },
      { id: 4013, label: "Black / M" },
    ],
  });
  saveSecrets();

  return productId;
};

const readFrom = () => Object.values(store.ordersCursor()?.byKey ?? {});

const orderCards = () =>
  store.listOpenTasks().filter((t) => t.origin === "order" && t.state.kind === "blocked");

const refuseCards = () => {
  const aside = `${tasksDir()}.aside`;
  renameSync(tasksDir(), aside);
  const undo = refuseWritesUnder(tasksDir());

  return () => {
    undo();
    renameSync(aside, tasksDir());
  };
};

const onlySale = () => {
  const [order] = store.listOrders();

  if (order?.kind !== "sale") {
    throw new Error("no sale was kept");
  }

  return order;
};

const pumpUntilSettled = async (pulses = 3) => {
  await pumpOrders(NOW, "read");

  for (let i = 0; i < pulses; i += 1) {
    await pumpOrders(NOW, "price");
  }
};

describe("the order pump", () => {
  it("sends only paid checkouts on a listing's link to Printful, as drafts built from the listing", async () => {
    const productId = openShop();

    const world = fakeWorld({
      sessions: [
        checkout("cs_paid"),
        checkout("cs_unpaid", { payment_status: "unpaid" }),
        checkout("cs_open", { payment_status: "unpaid", status: "open" }),
        checkout("cs_elsewhere", { payment_link: "plink_someone_else" }),
      ],
    });

    await pumpOrders(NOW, "read");

    assert.deepEqual(
      store.listOrders().map((o) => o.sessionId),
      ["cs_paid"],
    );
    assert.equal(world.creates, 1);
    assert.deepEqual([...world.orders.values()][0]?.body, {
      external_id: orderIdOf("cs_paid"),
      order_items: [
        {
          catalog_variant_id: 4013,
          name: "Launch tee",
          placements: [
            { layers: [{ type: "file", url: FILE_URL }], placement: "front", technique: "dtg" },
          ],
          quantity: 1,
          retail_price: "28.00",
          source: "catalog",
        },
      ],
      recipient: {
        address1: "1 Main St",
        city: "Springfield",
        country_code: "US",
        email: "ada@example.com",
        name: "Ada Buyer",
        state_code: "IL",
        zip: "62701",
      },
      retail_costs: { currency: "USD", shipping: "7.99" },
      shipping: "STANDARD",
    });
    assert.partialDeepStrictEqual(onlySale(), {
      collectedCents: 3599,
      paymentIntent: "pi_cs_paid",
      productId,
      stage: { kind: "pricing", printfulId: 9001 },
      variant: { id: 4013, label: "Black / M" },
    });
    assert.equal(
      store.recentTeamMessages().at(-1)?.text,
      `📦 Sold Launch tee (Black / M) for $35.99 on ${productId}: it goes to Printful now.`,
    );
    assert.match(orderIdOf("cs_paid"), /^[\w-]{32}$/u);
  });

  it("confirms a draft Printful priced at no more than the buyer paid, once", async () => {
    openShop();
    const world = fakeWorld({ pricingReads: 2, sessions: [checkout("cs_paid")] });

    await pumpUntilSettled(5);

    assert.equal(world.confirmations, 1);
    assert.partialDeepStrictEqual(onlySale(), {
      costCents: 2410,
      printfulStatus: "pending",
      stage: { kind: "confirmed", printfulId: 9001 },
    });
    assert.deepEqual(orderCards(), []);
  });

  it("never makes an order twice for a checkout read again, or one a restart finds already sent", async () => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_paid")] });
    await pumpOrders(NOW, "read");
    await pumpOrders(NOW + 600_000, "read");
    store.initStore();
    await pumpOrders(NOW + 1_200_000, "read");
    assert.equal(store.listOrders().length, 1);
    assert.equal(world.creates, 1);

    const [kept] = store.listOrders();

    if (kept?.kind !== "sale") {
      throw new Error("no sale");
    }

    store.updateSale(kept.id, { stage: { kind: "received", tries: 0 } });
    await pumpOrders(NOW + 1_800_000, "read");
    assert.equal(world.creates, 1);
    assert.equal(world.confirmations, 1);
    assert.deepEqual(onlySale().stage, { kind: "confirmed", printfulId: 9001 });
  });

  it("never confirms twice when a confirmation's answer is lost", async () => {
    openShop();
    const world = fakeWorld({ lostConfirmations: 1, sessions: [checkout("cs_paid")] });

    await pumpUntilSettled(4);

    assert.equal(world.confirmations, 1);
    assert.partialDeepStrictEqual(onlySale(), {
      printfulStatus: "pending",
      stage: { kind: "confirmed", printfulId: 9001 },
    });
  });

  it("leaves a draft that costs more than the buyer paid, and hands the founder the numbers", async () => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_paid")], totalUsd: "36.50" });

    await pumpUntilSettled();

    assert.equal(world.confirmations, 0);
    assert.partialDeepStrictEqual(onlySale(), {
      costCents: 3650,
      stage: { kind: "held", printfulId: 9001 },
    });
    const [card] = orderCards();
    assert.equal(
      card?.title,
      `Order ${orderIdOf("cs_paid").slice(0, 8)}: Printful wants more than the buyer paid`,
    );
    assert.equal(card?.assigneeId, null);
    const ask = card?.state.kind === "blocked" ? card.state.ask : null;
    assert.equal(ask?.type, "action");
    assert.ok(
      (ask?.type === "action" ? `${ask.action}\n${ask.instructions}` : "").includes(
        "Ada Buyer's Launch tee (Black / M), ada@example.com: paid $35.99 on acme, Stripe payment pi_cs_paid\nPrintful charges $36.50 to print and ship it, and the buyer paid $35.99",
      ),
    );

    await pumpUntilSettled();
    assert.equal(orderCards().length, 1);
    settleOrderCard(card?.id ?? "", { kind: "done", note: "refunded" });
    assert.deepEqual(orderCards(), []);
    assert.deepEqual(store.listOpenTasks(), []);
    assert.ok(store.recentTeamMessages().at(-1)?.text.includes("done — refunded"));
  });

  it("leaves a draft paid other than by card, whose Stripe fee can pass a card's", async () => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_paid")], totalUsd: "34.00" });
    world.paidWith.set("pi_cs_paid", "klarna");

    await pumpUntilSettled();

    assert.equal(world.confirmations, 0);
    assert.partialDeepStrictEqual(onlySale(), {
      costCents: 3400,
      stage: { kind: "held", printfulId: 9001 },
    });
    const [card] = orderCards();
    assert.equal(
      card?.title,
      `Order ${orderIdOf("cs_paid").slice(0, 8)}: its buyer paid with klarna, not a card`,
    );
  });

  it("hands the founder an order Printful marks failed", async () => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_paid")] });
    await pumpUntilSettled();
    const [sent] = world.orders.values();

    if (!sent) {
      throw new Error("nothing was sent");
    }

    sent.status = "failed";

    await pumpOrders(NOW + 600_000, "read");

    assert.equal(onlySale().printfulStatus, "failed");
    assert.deepEqual(
      orderCards().map((t) => t.title),
      [`Order ${orderIdOf("cs_paid").slice(0, 8)}: Printful marked it failed`],
    );
    const [card] = orderCards();
    const ask = card?.state.kind === "blocked" ? card.state.ask : null;
    assert.ok(
      (ask?.type === "action" ? ask.instructions : "").includes("refund the buyer in Stripe"),
    );
  });

  it("hands the founder an order Printful's confirmation answers onhold", async () => {
    openShop();
    fakeWorld({ confirmedAs: "onhold", sessions: [checkout("cs_paid")] });

    await pumpUntilSettled();
    await pumpOrders(NOW + 600_000, "track");
    await pumpOrders(NOW + 1_200_000, "track");

    assert.partialDeepStrictEqual(onlySale(), {
      printfulStatus: "onhold",
      stage: { kind: "confirmed", printfulId: 9001 },
    });
    assert.deepEqual(
      orderCards().map((t) => t.title),
      [`Order ${orderIdOf("cs_paid").slice(0, 8)}: Printful marked it onhold`],
    );
  });

  it("hands the founder an order first read failed after its confirmation's answer was lost", async () => {
    openShop();

    const world = fakeWorld({
      confirmedAs: "failed",
      lostConfirmations: 1,
      sessions: [checkout("cs_paid")],
    });

    await pumpUntilSettled(4);

    assert.equal(world.confirmations, 1);
    assert.equal(onlySale().printfulStatus, "failed");
    assert.equal(orderCards().length, 1);
  });

  it("hands the founder a failed order a restart finds by its external id", async () => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_paid")] });
    await pumpUntilSettled();
    const [sent] = world.orders.values();

    if (!sent) {
      throw new Error("nothing was sent");
    }

    sent.status = "failed";
    store.updateSale(onlySale().id, {
      printfulStatus: null,
      stage: { kind: "received", tries: 0 },
    });

    await pumpOrders(NOW + 600_000, "track");

    assert.equal(world.creates, 1);
    assert.partialDeepStrictEqual(onlySale(), {
      printfulStatus: "failed",
      stage: { kind: "confirmed", printfulId: 9001 },
    });
    assert.equal(orderCards().length, 1);
  });

  it("takes on a draft the founder confirmed by hand just before IdleBiz did, with no card", async () => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_paid")] });
    world.beforeConfirm = (order) => {
      order.status = "pending";
    };

    await pumpUntilSettled();

    assert.equal(world.confirmations, 0);
    assert.partialDeepStrictEqual(onlySale(), {
      printfulStatus: "pending",
      stage: { kind: "confirmed", printfulId: 9001 },
    });
    assert.deepEqual(orderCards(), []);
  });

  it("still ships and tracks a retired product's orders, and takes those its live link still sells", async () => {
    const productId = openShop();
    store.createProduct({ description: "the next idea", name: "Next" });
    const world = fakeWorld({ pricingReads: 2, sessions: [checkout("cs_paid")] });
    await pumpOrders(NOW, "read");
    store.killProduct(productId, "dud", null);

    await pumpUntilSettled(4);
    world.sessions.push(checkout("cs_later", { created: NOW_S + 60 }));
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    await pumpUntilSettled(4);

    assert.equal(world.confirmations, 2);
    assert.deepEqual(
      store.listOrders().map((o) => [o.sessionId, o.productId]),
      [
        ["cs_paid", productId],
        ["cs_later", productId],
      ],
    );
    assert.deepEqual(orderCards(), []);
  });

  it("still ships what a retired product's switched-off link was paid, even a checkout opened before and paid after", async () => {
    const productId = openShop();
    store.createProduct({ description: "the next idea", name: "Next" });
    const world = fakeWorld({ sessions: [checkout("cs_paid")] });
    await pumpOrders(NOW, "read");

    await retireProduct(productId, "dud", null);
    world.sessions.push(checkout("cs_late", { created: NOW_S - 60 }));
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    await pumpUntilSettled(4);

    assert.deepEqual(world.switchedOff, [LINK]);
    assert.equal(store.getListing("launch-tee")?.paymentLink.state.kind, "switched-off");
    assert.equal(world.confirmations, 2);
    assert.deepEqual(
      store.listOrders().map((o) => [o.sessionId, o.productId]),
      [
        ["cs_paid", productId],
        ["cs_late", productId],
      ],
    );
    assert.deepEqual(orderCards(), []);
    assert.ok(
      store
        .recentTeamMessages(50)
        .map((m) => m.text)
        .includes(
          `📦 Sold Launch tee (Black / M) for $35.99 on ${productId}, paid on a link since switched off: it goes to Printful now.`,
        ),
    );
  });

  it("moves past checkouts one read cannot reach, and tells the founder", async () => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_paid")] });
    world.endless = true;

    await pumpOrders(NOW, "read");

    assert.deepEqual(readFrom(), [NOW_S - 3601]);
    assert.deepEqual(
      orderCards().map((t) => t.title),
      ["Paid orders may have been missed"],
    );
    assert.equal(store.listOrders().length, 1);
  });

  it("keeps where the next read starts, holding it for a checkout that may still be paid", async () => {
    openShop();
    const openedAt = NOW_S - 7200;

    const world = fakeWorld({
      sessions: [
        checkout("cs_open", { created: openedAt, payment_status: "unpaid", status: "open" }),
      ],
    });

    await pumpOrders(NOW, "read");
    const foundedAt = store.requireCompany().createdAt;
    assert.deepEqual(world.checkoutReads, [Math.floor(foundedAt / 1000) - 1]);
    assert.deepEqual(readFrom(), [openedAt - 1]);

    world.sessions = [
      checkout("cs_open", { created: openedAt, payment_status: "unpaid", status: "expired" }),
    ];
    store.initStore();
    await pumpOrders(NOW, "read");
    assert.equal(world.checkoutReads.at(-1), openedAt - 1);
    assert.deepEqual(readFrom(), [NOW_S - 600]);
  });

  it("prices a test-mode checkout, then deletes its draft, since nobody paid, even one dearer than the payment", async () => {
    openShop(false);
    saveSecrets("rk_test_founder");

    const world = fakeWorld({
      sessions: [checkout("cs_test", { livemode: false })],
      totalUsd: "36.50",
    });

    await pumpUntilSettled();

    assert.equal(world.confirmations, 0);
    assert.equal(world.discards, 1);
    assert.equal(world.orders.size, 0);
    assert.partialDeepStrictEqual(onlySale(), {
      costCents: 3650,
      printfulStatus: "deleted",
      stage: { kind: "test", printfulId: 9001 },
    });
    assert.deepEqual(orderCards(), []);
  });

  it("sends nothing for a design that changed since the founder signed it", async () => {
    openShop();
    const world = fakeWorld({ design: new Uint8Array([1, 2, 3]), sessions: [checkout("cs_paid")] });

    await pumpOrders(NOW, "read");

    assert.equal(world.creates, 0);
    assert.partialDeepStrictEqual(onlySale().stage, { kind: "held", printfulId: null });
    assert.deepEqual(
      orderCards().map((t) => t.title),
      [`Order ${orderIdOf("cs_paid").slice(0, 8)}: its design changed`],
    );
  });

  it("keeps a paid checkout it cannot send, and hands it to the founder", async () => {
    openShop();

    const world = fakeWorld({
      sessions: [checkout("cs_nowhere", { collected_information: null })],
    });

    await pumpOrders(NOW, "read");

    assert.equal(world.creates, 0);
    assert.equal(store.listOrders().length, 1);
    assert.partialDeepStrictEqual(store.listOrders(), [
      { kind: "unreadable", why: "Stripe's checkout carries no whole US shipping address" },
    ]);
    assert.equal(orderCards().length, 1);
  });

  it("asks Stripe nothing without a key", async () => {
    openShop();
    writeFileSync(path.join(root, "vault.json"), JSON.stringify({ PRINTFUL_TOKEN: "pf_token" }));
    const world = fakeWorld({ sessions: [checkout("cs_paid")] });

    await pumpOrders(NOW, "read");

    assert.deepEqual(world.checkoutReads, []);
  });

  it("cards the founder when no live key reads a live link that still takes money", async () => {
    openShop();
    writeFileSync(path.join(root, "vault.json"), JSON.stringify({ PRINTFUL_TOKEN: "pf_token" }));
    fakeWorld({ sessions: [checkout("cs_paid")] });

    await pumpOrders(NOW, "read");
    assert.deepEqual(
      orderCards().map((t) => t.title),
      ["Paid orders wait for a live Stripe account"],
    );

    const [card] = orderCards();
    settleOrderCard(card?.id ?? "", { kind: "done", note: "" });
    saveSecrets("rk_test_founder");

    const world = fakeWorld({
      sessions: [checkout("cs_paid"), checkout("cs_test", { livemode: false })],
    });

    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    assert.deepEqual(
      orderCards().map((t) => t.title),
      ["Paid orders wait for a live Stripe account"],
    );
    assert.deepEqual(
      store.listOrders().map((o) => o.sessionId),
      ["cs_test"],
    );
    assert.equal(world.checkoutReads.length, 1);
  });

  it("raises no key card once every live link that could owe a buyer is switched off", async () => {
    openShop();

    for (const held of store.paymentLinks()) {
      store.setLinkState(held, { at: NOW, by: "idlebiz", kind: "switched-off" });
    }

    writeFileSync(path.join(root, "vault.json"), JSON.stringify({ PRINTFUL_TOKEN: "pf_token" }));
    fakeWorld();

    await pumpOrders(NOW, "read");

    assert.deepEqual(orderCards(), []);
  });

  it("keeps each paid checkout on a create_payment_link link, and cards the founder only for a live one with a delivery", async () => {
    foundAcme([], { businessType: "vc", mission: "sell deal memos" });
    saveSecrets();
    const productId = store.listProducts()[0]?.id ?? "";

    const memo = (id: string, over: Partial<CheckoutSession> = {}) =>
      checkout(id, {
        amount_total: 900,
        collected_information: null,
        custom_fields: null,
        line_items: { data: [{ description: "Acme teardown", quantity: 1 }] },
        metadata: { delivery: "Email the PDF at memos/acme.pdf", product: productId },
        payment_link: "plink_memo",
        ...over,
      });

    const world = fakeWorld({
      sessions: [
        memo("cs_delivered"),
        memo("cs_tip", { metadata: { product: productId } }),
        memo("cs_unpaid", { payment_status: "unpaid" }),
        memo("cs_foreign", { metadata: { delivery: "x", product: "someone-elses" } }),
        memo("cs_lost_listing", { metadata: { listing: "gone", product: productId } }),
      ],
    });

    await pumpOrders(NOW, "read");

    assert.equal(world.creates, 0);
    assert.equal(store.listOrders().length, 3);
    assert.partialDeepStrictEqual(store.listOrders(), [
      { delivery: "Email the PDF at memos/acme.pdf", kind: "link", name: "Acme teardown" },
      { delivery: null, kind: "link", sessionId: "cs_tip" },
      { kind: "unreadable", listingId: "gone", sessionId: "cs_lost_listing" },
    ]);
    const cards = orderCards();
    assert.equal(cards.length, 3);
    assert.ok(
      new Set(cards.map((t) => t.title)).isSupersetOf(
        new Set([
          "Buyers wait for the company's email",
          `Order ${orderIdOf("cs_lost_listing").slice(0, 8)}: IdleBiz cannot send it`,
          `Order ${orderIdOf("cs_delivered").slice(0, 8)}: deliver it`,
        ]),
      ),
    );
    assert.partialDeepStrictEqual(cards.find((t) => t.title.endsWith(": deliver it"))?.state, {
      ask: {
        action: 'Send ada@example.com what "Acme teardown" promised',
        instructions: `"Acme teardown", ada@example.com: paid $9.00 on ${productId}, Stripe payment pi_cs_delivered. The team says to send: Email the PDF at memos/acme.pdf Press Done once it is sent. If you can't deliver it, refund the buyer in Stripe.`,
      },
    });
    assert.deepEqual(
      store.recentTeamMessages().map((m) => m.text),
      [
        `💵 Sold "Acme teardown" for $9.00 on ${productId}: the founder delivers it.`,
        `💵 Sold "Acme teardown" for $9.00 on ${productId}.`,
      ],
    );

    store.createProduct({ description: "the next idea", name: "Next" });
    store.killProduct(productId, "dud", null);
    world.sessions.push(memo("cs_after", { created: NOW_S + 60 }));
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    assert.partialDeepStrictEqual(store.listOrders().at(-1), { productId, sessionId: "cs_after" });
    assert.equal(orderCards().length, 4);
  });

  it("keeps each key's place, so a live sale paid while a test key was saved is still taken", async () => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_before")] });
    await pumpOrders(NOW, "read");

    saveSecrets("rk_test_founder");
    world.sessions.push(checkout("cs_while_testing", { created: NOW_S + 600 }));
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    await pumpOrders(NOW + 2 * CHECKOUTS_READ_MS, "read");
    assert.deepEqual(
      store.listOrders().map((o) => o.sessionId),
      ["cs_before"],
    );

    saveSecrets();
    await pumpOrders(NOW + 3 * CHECKOUTS_READ_MS, "read");
    assert.deepEqual(
      store.listOrders().map((o) => o.sessionId),
      ["cs_before", "cs_while_testing"],
    );
    assert.equal(world.checkoutReads.at(-1), NOW_S - 600);
  });

  it("starts a rolled key where its mode's reads stopped, not from the founding", async () => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_paid")] });
    await pumpOrders(NOW, "read");

    saveSecrets("rk_live_rolled");
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");

    assert.deepEqual(world.checkoutReads, [
      Math.floor(store.requireCompany().createdAt / 1000) - 1,
      NOW_S - 600,
    ]);
  });

  it("leaves a draft Printful prices above what Stripe's fee leaves of the payment", async () => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_paid")], totalUsd: "34.50" });

    await pumpUntilSettled();

    assert.equal(world.confirmations, 0);
    assert.partialDeepStrictEqual(onlySale().stage, { kind: "held", printfulId: 9001 });
    const [card] = orderCards();
    const ask = card?.state.kind === "blocked" ? card.state.ask : null;
    assert.ok(
      (ask?.type === "action" ? ask.instructions : "").includes(
        "the buyer paid $35.99, of which Stripe's fee may leave $34.10",
      ),
    );
  });

  it("never confirms a draft whose payment the founder refunded in Stripe", async () => {
    openShop();
    const world = fakeWorld({ pricingReads: 1, sessions: [checkout("cs_paid")] });
    await pumpOrders(NOW, "read");
    world.refunded.add("pi_cs_paid");

    await pumpUntilSettled();

    assert.equal(world.confirmations, 0);
    assert.partialDeepStrictEqual(onlySale().stage, { kind: "held", printfulId: 9001 });
    assert.deepEqual(
      orderCards().map((t) => t.title),
      [`Order ${orderIdOf("cs_paid").slice(0, 8)}: its payment was refunded or disputed`],
    );
  });

  it("cards the founder at once, naming the grant, when the key cannot read the payment's charges", async () => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_paid")] });
    world.chargesRefused = true;

    await pumpUntilSettled(1);

    assert.equal(world.confirmations, 0);
    assert.partialDeepStrictEqual(onlySale().stage, { kind: "held", printfulId: 9001 });
    const cards = orderCards();
    assert.deepEqual(
      cards.map((t) => t.title),
      [`Order ${orderIdOf("cs_paid").slice(0, 8)}: Stripe won't let IdleBiz read its payment`],
    );
    assert.ok(JSON.stringify(cards[0]?.state).includes("Read on Charges"));
  });

  it("finds the draft a last timed-out send made, rather than have the founder place a second", async () => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_paid")] });
    await pumpOrders(NOW, "read");
    world.orders.clear();
    world.lostCreates = 1;
    store.updateSale(onlySale().id, { stage: { kind: "received", tries: 5 } });

    await pumpOrders(NOW + 600_000, "track");

    assert.equal(world.creates, 2);
    assert.partialDeepStrictEqual(onlySale().stage, { kind: "pricing", printfulId: 9002 });
    assert.deepEqual(orderCards(), []);
  });

  it("cards the founder even when the order cannot be kept, and only once when it is", async (t) => {
    const productId = openShop();
    fakeWorld({ sessions: [checkout("cs_nowhere", { collected_information: null })] });
    const logged = t.mock.method(console, "error");
    const undo = refuseWritesUnder(ordersDir());

    try {
      await pumpOrders(NOW, "read");
    } finally {
      undo();
      logged.mock.restore();
    }

    assert.deepEqual(store.listOrders(), []);
    assert.equal(orderCards().length, 1);

    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    assert.equal(store.listOrders().length, 1);
    assert.partialDeepStrictEqual(store.listOrders(), [{ kind: "unreadable", productId }]);
    assert.equal(orderCards().length, 1);
  });

  it("cards the founder on the next read when the card for an order it holds cannot be written", async (t) => {
    openShop();
    fakeWorld({ design: new Uint8Array([1]), sessions: [checkout("cs_one")] });
    const undo = refuseCards();
    t.mock.method(console, "error", () => {});
    await pumpOrders(NOW, "read");
    undo();
    await pumpOrders(NOW, "track");
    await pumpOrders(NOW, "track");

    assert.equal(onlySale().stage.kind, "held");
    assert.equal(orderCards().length, 1);
  });

  it("cards the founder on the next read when the card for a failed order cannot be written", async (t) => {
    openShop();
    const world = fakeWorld({ sessions: [checkout("cs_one")] });
    await pumpUntilSettled();
    const [sent] = world.orders.values();

    if (sent === undefined) {
      throw new Error("Printful took no order");
    }

    sent.status = "failed";
    const undo = refuseCards();
    t.mock.method(console, "error", () => {});
    await pumpOrders(NOW, "track");
    undo();
    await pumpOrders(NOW, "track");
    await pumpOrders(NOW, "track");

    assert.equal(onlySale().printfulStatus, "failed");
    assert.equal(orderCards().length, 1);
  });

  it("tells the room, not the founder, of a test-mode checkout it cannot send", async () => {
    openShop(false);
    saveSecrets("rk_test_founder");
    fakeWorld({
      sessions: [checkout("cs_test", { collected_information: null, livemode: false })],
    });

    await pumpOrders(NOW, "read");

    assert.equal(store.listOrders().length, 1);
    assert.partialDeepStrictEqual(store.listOrders(), [{ kind: "unreadable", livemode: false }]);
    assert.deepEqual(orderCards(), []);
    assert.ok(store.recentTeamMessages().at(-1)?.text.includes("🧪 Test order"));
  });

  it("raises no card for a key that cannot read checkouts while nothing is sold", async () => {
    foundAcme([], { businessType: "vc", mission: "sell deal memos" });
    saveSecrets();
    answerFetch(() =>
      Promise.resolve(Response.json({ error: { message: "no checkout read" } }, { status: 403 })),
    );

    await pumpOrders(NOW, "read");

    assert.deepEqual(orderCards(), []);
  });

  it("cards the founder when a key that cannot read checkouts leaves a link's buyers owed a delivery unread", async () => {
    foundAcme([], { businessType: "vc", mission: "sell deal memos" });
    store.recordChargeLink({
      betId: null,
      cents: 500,
      createdAt: NOW - 1000,
      delivery: "Email the PDF",
      id: "plink_memo",
      livemode: true,
      name: "Memo",
      productId: store.listProducts()[0]?.id ?? "",
      state: { kind: "selling" },
      url: "https://buy.stripe.com/memo",
    });
    saveSecrets("rk_live_rotated");
    answerFetch(() =>
      Promise.resolve(Response.json({ error: { message: "no checkout read" } }, { status: 403 })),
    );

    await pumpOrders(NOW, "read");

    assert.deepEqual(
      orderCards().map((t) => t.title),
      ["Paid orders can't be read from Stripe"],
    );
  });

  it("deletes a test-mode draft Printful never finishes pricing, rather than leave it to be confirmed by hand", async () => {
    openShop(false);
    saveSecrets("rk_test_founder");

    const world = fakeWorld({
      pricingReads: 1000,
      sessions: [checkout("cs_test", { livemode: false })],
    });

    await pumpUntilSettled(25);

    assert.equal(world.discards, 1);
    assert.equal(world.orders.size, 0);
    assert.partialDeepStrictEqual(onlySale(), {
      costCents: null,
      printfulStatus: "deleted",
      stage: { kind: "test", printfulId: 9001 },
    });
    assert.deepEqual(orderCards(), []);
    assert.ok(store.recentTeamMessages().at(-1)?.text.includes("🧪 Test order"));
  });
});
