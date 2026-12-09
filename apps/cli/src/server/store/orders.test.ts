import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Listing } from "../stripe/link-record.ts";
import * as store from "./store.ts";
import { alumniDir, companyDir, retiredDir } from "../paths.ts";
import { foundAcme, freshSave } from "../test-support/save.ts";
import { firstProduct, launch, recruit } from "../test-support/store.ts";

freshSave();

const listingOf = (productId: string, id: string) =>
  ({
    betId: null,
    costCents: 1820,
    createdAt: 1,
    id,
    livemode: false,
    name: "Launch tee",
    paymentLink: { id: "plink_1", state: { kind: "selling" }, url: "https://buy.stripe.com/tee" },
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

describe("listings", () => {
  it("gives a namesake on any product the next id, and loads each back", () => {
    foundAcme();
    const first = firstProduct();
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    const id = store.newListingId("Launch tee");
    store.recordListing(listingOf(first.id, id));
    assert.equal(store.newListingId("Launch tee"), `${id}-2`);
    store.recordListing(listingOf(side.id, `${id}-2`));
    assert.throws(() => store.recordListing(listingOf(side.id, id)), /already kept/u);

    store.initStore();

    assert.deepEqual(
      store.listListings().map((l) => [l.productId, l.id]),
      [
        [first.id, id],
        [side.id, `${id}-2`],
      ],
    );
  });

  it("holds an id it handed out until the listing is kept or let go, so two listings never share one", () => {
    foundAcme();
    const first = firstProduct();
    const id = store.newListingId("Launch tee");
    assert.equal(store.newListingId("Launch tee"), `${id}-2`);
    store.releaseListingId(`${id}-2`);
    store.recordListing(listingOf(first.id, id));
    store.releaseListingId(id);

    assert.equal(store.newListingId("Launch tee"), `${id}-2`);
  });

  it("skips a listing file it cannot read, and keeps a retired product's, whose orders still ship", () => {
    foundAcme();
    firstProduct();
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    store.recordListing(listingOf(side.id, "launch-tee"));
    const broken = path.join(companyDir(), "listings", "broken.json");
    writeFileSync(broken, "{");

    const { skipped } = store.initStore();
    assert.equal(skipped.length, 1);
    assert.partialDeepStrictEqual(skipped, [{ kind: "listing", path: broken }]);
    store.killProduct(side.id, "dud", null);
    store.initStore();

    assert.equal(store.listListings().length, 1);
    assert.partialDeepStrictEqual(store.listListings(), [{ id: "launch-tee", productId: side.id }]);
  });
});

const saleOf = (productId: string, id: string) =>
  ({
    collectedCents: 3599,
    costCents: null,
    createdAt: 2,
    email: null,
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
      name: "Ada Buyer",
      phone: null,
      stateCode: "IL",
      zip: "62701",
    },
    sessionId: `cs_${id}`,
    stage: { kind: "received", tries: 0 },
    variant: { id: 4012, label: "Black / S" },
  }) as const;

describe("orders", () => {
  it("keeps each order of a kept listing across a restart and past its product's retirement", () => {
    foundAcme();
    const first = firstProduct();
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    assert.throws(() => store.recordOrder(saleOf(first.id, "order-a")), /no listing/u);
    store.recordListing(listingOf(first.id, "launch-tee"));
    store.recordListing(listingOf(side.id, "side-tee"));
    store.recordOrder(saleOf(first.id, "order-a"));
    store.recordOrder({ ...saleOf(side.id, "order-b"), listingId: "side-tee" });
    store.updateSale("order-a", { stage: { checks: 0, kind: "pricing", printfulId: 9001 } });
    assert.throws(() => store.recordOrder(saleOf(first.id, "order-a")), /already kept/u);
    const broken = path.join(companyDir(), "orders", "broken.json");
    writeFileSync(broken, "{");

    const { skipped } = store.initStore();
    assert.equal(skipped.length, 1);
    assert.partialDeepStrictEqual(skipped, [{ kind: "order", path: broken }]);
    assert.equal(store.listOrders().length, 2);
    assert.partialDeepStrictEqual(store.listOrders(), [
      { id: "order-a", stage: { kind: "pricing", printfulId: 9001 } },
      { id: "order-b" },
    ]);
    store.killProduct(side.id, "dud", null);
    store.updateSale("order-b", { printfulStatus: "pending" });
    store.initStore();
    assert.equal(store.listOrders().length, 2);
    assert.partialDeepStrictEqual(store.listOrders(), [
      { id: "order-a" },
      { id: "order-b", printfulStatus: "pending" },
    ]);
  });

  it("raises one card per subject, which no teammate can claim and only the founder settles", () => {
    foundAcme();
    const hired = store.createEmployee(recruit("Priya"));
    const ask = { action: "Settle it", draft: null, instructions: "why", type: "action" } as const;
    const subject = { kind: "order", orderId: "order-1", trouble: "trouble" } as const;
    const card = store.raiseOrderCard(subject, "Order 1: trouble", ask);
    assert.equal(store.raiseOrderCard(subject, "Order order-1 is in trouble", ask), null);
    assert.partialDeepStrictEqual(card, {
      assigneeId: null,
      origin: "order",
      productId: null,
      subject,
    });
    assert.equal(store.claimTask(card?.id ?? "", hired.id), null);
    store.initStore();
    assert.equal(store.listOpenTasks().length, 1);
    assert.partialDeepStrictEqual(store.listOpenTasks(), [
      { origin: "order", state: { ask, kind: "blocked" }, subject },
    ]);
    assert.partialDeepStrictEqual(
      store.raiseOrderCard({ ...subject, trouble: "more" }, "Order 1: trouble", ask),
      { subject: { trouble: "more" } },
    );

    assert.partialDeepStrictEqual(store.closeOrderCard(card?.id ?? ""), {
      state: { kind: "settled" },
      subject,
    });
    assert.equal(store.listOpenTasks().length, 1);
    assert.notEqual(store.raiseOrderCard(subject, "Order 1: trouble", ask), null);
  });
});

describe("archives", () => {
  it("keep a released employee's slug, so a namesake's release sticks across a restart", () => {
    foundAcme();
    const first = store.createEmployee(recruit("Priya"));
    store.archiveEmployee(first.id);
    const second = store.createEmployee(recruit("Priya"));
    assert.equal(second.id, `${first.id}-2`);
    store.archiveEmployee(second.id);
    store.initStore();
    assert.deepEqual(store.listEmployees(), []);
    assert.equal(existsSync(path.join(alumniDir(), first.id, "AGENTS.md")), true);
    assert.equal(existsSync(path.join(alumniDir(), second.id, "AGENTS.md")), true);
  });

  it("hand a namesake the next number after every one archived", () => {
    foundAcme();

    for (const slug of ["priya", "priya-2"]) {
      const emp = store.createEmployee(recruit("Priya"));
      assert.equal(emp.id, slug);
      store.archiveEmployee(emp.id);
    }

    assert.equal(store.createEmployee(recruit("Priya")).id, "priya-3");
  });

  it("keep an id past the slug length whole, so no namesake is handed it again", () => {
    foundAcme();
    const name = "A product whose name runs well past the slug length";
    const kept = store.createProduct({ description: "the first", name });
    const retired = store.createProduct({ description: "the second", name });
    assert.equal(retired.id, `${kept.id}-2`);
    store.killProduct(retired.id, "dud", null);
    assert.equal(existsSync(path.join(retiredDir(), retired.id, "PRODUCT.md")), true);
    assert.equal(store.createProduct({ description: "the third", name }).id, `${kept.id}-3`);
  });

  it("keep a retired product's slug, so a namesake's retirement sticks across a restart", () => {
    foundAcme();
    const first = firstProduct();
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    store.killProduct(side.id, "dud", null);
    const again = store.createProduct({ description: "a second try", name: "Side" });
    assert.equal(again.id, `${side.id}-2`);
    store.killProduct(again.id, "dud again", null);
    store.initStore();
    assert.deepEqual(
      store.listProducts().map((p) => p.id),
      [first.id],
    );
    assert.equal(existsSync(path.join(retiredDir(), side.id, "PRODUCT.md")), true);
    assert.equal(existsSync(path.join(retiredDir(), again.id, "PRODUCT.md")), true);
  });

  it("archive beside a namesake a save already holds, so the release sticks across a restart", () => {
    foundAcme();
    const first = firstProduct();
    const emp = store.createEmployee(recruit("Priya"));
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    const earlier = [path.join(alumniDir(), emp.id), path.join(retiredDir(), side.id)];

    for (const taken of earlier) {
      mkdirSync(taken, { recursive: true });
      writeFileSync(path.join(taken, "README.md"), "someone else's");
    }

    store.archiveEmployee(emp.id);
    store.killProduct(side.id, "dud", null);
    store.initStore();
    assert.deepEqual(store.listEmployees(), []);
    assert.deepEqual(
      store.listProducts().map((p) => p.id),
      [first.id],
    );
    assert.equal(existsSync(path.join(alumniDir(), `${emp.id}-2`, "AGENTS.md")), true);
    assert.equal(existsSync(path.join(retiredDir(), `${side.id}-2`, "PRODUCT.md")), true);

    for (const taken of earlier) {
      assert.equal(readFileSync(path.join(taken, "README.md"), "utf-8"), "someone else's");
    }
  });

  it("refuse a release or a retirement the move cannot make, and nothing leaves", () => {
    foundAcme();
    const emp = store.createEmployee(recruit("Priya"));
    const task = store.createTask({ assigneeId: emp.id, origin: "founder", title: "Ship it" });
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    const bet = launch(side.id);

    for (const archive of [alumniDir(), retiredDir()]) {
      writeFileSync(archive, "not a directory");
    }

    assert.throws(() => store.archiveEmployee(emp.id));
    assert.throws(() => store.killProduct(side.id, "dud", null));
    assert.deepEqual(
      store.listEmployees().map((e) => e.id),
      [emp.id],
    );
    assert.equal(store.getTask(task.id)?.assigneeId, emp.id);
    assert.notEqual(store.getProduct(side.id), null);
    assert.equal(store.getBet(bet.id)?.state.kind, "open");
  });
});
