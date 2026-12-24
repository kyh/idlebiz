import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { parseJson } from "@repo/domain/json";
import type { CheckoutSession } from "../stripe/checkouts.ts";
import type { ChargeLink } from "../stripe/link-record.ts";
import * as store from "../store/store.ts";
import { retireProduct } from "../company/actions.ts";
import { wakeForEvents } from "../company/events.ts";
import { switchOffBeforeReset } from "../stripe/reset-links.ts";
import { switchOffRetiredLinks } from "../stripe/retired-links.ts";
import { MAX_MAIL_TRIES } from "./buyer-mail.ts";
import { CHECKOUTS_READ_MS } from "./intake.ts";
import type { LinkOrder } from "./order.ts";
import { pumpOrders } from "./pump.ts";
import { tasksDir } from "../paths.ts";
import { refuseWritesUnder } from "../test-support/refused-writes.ts";
import { foundAcme, freshSave } from "../test-support/save.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";

interceptNetwork();

const root = freshSave();

const NOW = 1_800_000_000_000;
const NOW_S = NOW / 1000;
const DAY_S = 86_400;
const LINK = "plink_pro";
const PRICE = "price_pro";
const PORTAL = "https://billing.stripe.com/p/login/acme";
const PAGE = "https://acme-site.vercel.app/unlock";

interface Subscription {
  id: string;
  status: string;
  cancel_at: number | null;
  moved?: boolean;
}

interface Invoice {
  id: string;
  subscription: string;
  reason: string;
  status: string;
}

const MailSchema = z.object({ subject: z.string(), text: z.string(), to: z.array(z.string()) });

type Mail = z.infer<typeof MailSchema>;

const fakeWorld = (sessions: CheckoutSession[]) => {
  const world = {
    cancelAnswer: 200,
    checkoutsAnswer: 200,
    listAnswer: 200,
    cancelled: new Array<string>(),
    invoices: new Array<Invoice>(),
    invoiceReads: 0,
    mailAnswer: 200,
    mails: new Array<Mail>(),
    opened: new Array<string>(),
    pageLands: "/",
    sessions,
    subscriptions: new Array<Subscription>(),
  };

  const answered = ({ cancel_at, id, status }: Subscription) => ({
    cancel_at,
    id,
    latest_invoice: world.invoices.findLast((invoice) => invoice.subscription === id)?.id,
    status,
  });

  const stripe = (pathname: string, params: URLSearchParams, posted: boolean) => {
    const id = /^\/v1\/subscriptions\/(?<id>\w+)$/u.exec(pathname)?.groups?.id;
    const named = world.subscriptions.find((subscription) => subscription.id === id);

    if (named !== undefined && !posted) {
      return Response.json(answered(named));
    }

    if (id !== undefined && posted) {
      if (world.cancelAnswer !== 200) {
        return Response.json(
          { error: { message: "lacks rak_subscription_write" } },
          { status: world.cancelAnswer },
        );
      }

      world.cancelled.push(id);

      return Response.json({ cancel_at: NOW_S + 20 * DAY_S, id, status: "active" });
    }

    if (pathname.startsWith("/v1/payment_links/")) {
      return Response.json({ active: false, id: LINK });
    }

    if (pathname === "/v1/checkout/sessions") {
      if (world.checkoutsAnswer !== 200) {
        return Response.json({}, { status: world.checkoutsAnswer });
      }

      const after = Number(params.get("created[gt]"));

      return Response.json({
        data: world.sessions.filter((session) => session.created > after),
        has_more: false,
      });
    }

    if (pathname === "/v1/subscriptions" && params.get("price") === PRICE) {
      if (world.listAnswer !== 200) {
        return Response.json({}, { status: world.listAnswer });
      }

      return Response.json({
        data: world.subscriptions.filter(({ moved }) => moved !== true).map(answered),
        has_more: false,
      });
    }

    if (pathname === "/v1/invoices") {
      world.invoiceReads += 1;
      const asked = params.get("subscription");

      return Response.json({
        data: world.invoices
          .filter(({ subscription }) => subscription === asked)
          .map(({ id: invoice, reason, status, subscription }) => ({
            amount_paid: 900,
            billing_reason: reason,
            created: NOW_S,
            currency: "usd",
            customer_email: "ada@example.com",
            id: invoice,
            livemode: true,
            parent: { subscription_details: { metadata: { product: "acme" }, subscription } },
            payments: { data: [{ payment: { payment_intent: `pi_${invoice}` } }] },
            status,
          })),
        has_more: false,
      });
    }

    throw new Error(`unexpected call to ${pathname}`);
  };

  answerFetch((url: string, init: RequestInit) => {
    const { host, pathname, searchParams } = new URL(url);

    if (host === "api.stripe.com") {
      return stripe(pathname, searchParams, init.method === "POST");
    }

    if (host === "api.resend.com" && pathname === "/emails") {
      if (world.mailAnswer !== 200) {
        return Response.json({ message: "domain not verified" }, { status: world.mailAnswer });
      }

      world.mails.push(MailSchema.parse(parseJson(z.string().parse(init.body))));

      return Response.json({ id: `mail_${world.mails.length}` });
    }

    if (host === "acme-site.vercel.app") {
      if (pathname !== "/unlock") {
        return new Response("home");
      }

      world.opened.push(url);

      return new Response(null, {
        headers: { Location: `https://${host}${world.pageLands}` },
        status: 307,
      });
    }

    throw new Error(`unexpected call to ${url}`);
  });

  return world;
};

const paid = (id: string, over: Partial<CheckoutSession> = {}): CheckoutSession => ({
  amount_total: 900,
  created: NOW_S - 3600,
  currency: "usd",
  customer_details: { email: "ada@example.com" },
  id,
  line_items: { data: [{ description: "Pro plan", quantity: 1 }] },
  livemode: true,
  metadata: { product: "acme" },
  payment_intent: `pi_${id}`,
  payment_link: LINK,
  payment_status: "paid",
  status: "complete",
  ...over,
});

const subscribed = (id: string, over: Partial<CheckoutSession> = {}): CheckoutSession =>
  paid(id, { payment_intent: null, subscription: `sub_${id}`, ...over });

const saveVault = (email: boolean) => {
  const stripe = { STRIPE_SECRET_KEY: "rk_live_founder" };
  writeFileSync(
    path.join(root, "vault.json"),
    JSON.stringify(email ? { ...stripe, RESEND_API_KEY: "re_k_00000000" } : stripe),
  );

  if (email) {
    writeFileSync(
      path.join(root, "email.json"),
      JSON.stringify({ from: "Acme <hi@acme.dev>", inbox: "hi@acme.dev", since: 0 }),
    );
  } else {
    rmSync(path.join(root, "email.json"), { force: true });
  }
};

const SUBSCRIPTION = { every: "month", manageUrl: PORTAL, priceId: PRICE } as const;

const openShop = (over: Partial<ChargeLink> = {}, email = true) => {
  foundAcme([]);
  saveVault(email);
  store.recordChargeLink({
    afterPayment: PAGE,
    betId: null,
    cents: 900,
    createdAt: 1,
    delivery: null,
    id: LINK,
    livemode: true,
    name: "Pro plan",
    productId: "acme",
    state: { kind: "selling" },
    url: "https://buy.stripe.com/pro",
    ...over,
  });
};

const onlyOrder = (): LinkOrder => {
  const [order] = store.listOrders();

  if (order?.kind !== "link") {
    throw new Error("no link order was kept");
  }

  return order;
};

const owedEachMonth = () => {
  openShop({ delivery: "Email the new issue", subscription: SUBSCRIPTION });

  const world = fakeWorld([
    subscribed("cs_ada", { metadata: { delivery: "Email the new issue", product: "acme" } }),
  ]);

  world.subscriptions.push({ cancel_at: null, id: "sub_cs_ada", status: "active" });
  world.invoices.push({
    id: "in_first",
    reason: "subscription_create",
    status: "paid",
    subscription: "sub_cs_ada",
  });

  const renew = (id: string, status = "paid") => {
    world.invoices.push({ id, reason: "subscription_cycle", status, subscription: "sub_cs_ada" });
  };

  return { renew, world };
};

const keptSessions = () => store.listOrders().map((o) => o.sessionId);

const cards = () =>
  store
    .listOpenTasks()
    .flatMap((t) => (t.origin === "order" && t.state.kind === "blocked" ? [t] : []));

const cardTitles = () => cards().map((t) => t.title.replace(/^Order [\w-]+: /u, ""));

describe("mailing a buyer", () => {
  it("opens their own link, then mails it to them once", async () => {
    openShop();
    const world = fakeWorld([paid("cs_ada")]);
    await pumpOrders(NOW, "read");
    await pumpOrders(NOW, "track");

    const access = `${PAGE}?session_id=cs_ada`;
    assert.deepEqual(world.opened, [access]);
    assert.deepEqual(world.mails, [
      {
        subject: "Your purchase: Pro plan",
        text: [
          'Thanks for buying "Pro plan" from Acme. You paid $9.00.',
          `Open it here, on any device:\n${access}`,
          "Keep this email: that link is your way back in, and anyone who has it can use it.",
          "If anything is wrong, reply to this email.",
        ].join("\n\n"),
        to: ["ada@example.com"],
      },
    ]);
    assert.equal(onlyOrder().access, access);
    assert.equal(onlyOrder().mail?.kind, "sent");
    assert.deepEqual(cards(), []);
  });

  it("says a delivery is coming, and never repeats the team's words for the founder", async () => {
    openShop();

    const world = fakeWorld([
      paid("cs_ada", { metadata: { delivery: "Send keys.txt line 4", product: "acme" } }),
    ]);

    await pumpOrders(NOW, "read");

    const said = world.mails.map(({ text }) => text).join("");
    assert.ok(said.includes("A person sends what you bought to this email address"));
    assert.ok(!said.includes("keys.txt"));
    assert.deepEqual(cardTitles(), ["deliver it"]);
  });

  it("waits for the company's email, asking the founder for it once, and mails once it is there", async () => {
    openShop({}, false);
    const world = fakeWorld([paid("cs_ada"), paid("cs_bo")]);
    await pumpOrders(NOW, "read");
    await pumpOrders(NOW, "track");

    assert.deepEqual(cardTitles(), ["Buyers wait for the company's email"]);
    assert.equal(world.opened.length, 2);
    assert.deepEqual(world.mails, []);

    saveVault(true);
    await pumpOrders(NOW, "track");
    assert.equal(world.mails.length, 2);
  });

  it("holds the mail while the page refuses a paid buyer, tells the lead, and sends it once fixed", async () => {
    openShop();
    const world = fakeWorld([paid("cs_ada")]);
    world.pageLands = "/?unlock=refused";
    await pumpOrders(NOW, "read");
    wakeForEvents(Date.now(), () => {});
    await pumpOrders(NOW, "track");
    assert.equal(
      store.recentTeamMessages().some((m) => m.text.startsWith("🚪")),
      false,
    );
    await pumpOrders(NOW, "track");
    await pumpOrders(NOW, "track");

    const told = store.recentTeamMessages().filter((m) => m.text.startsWith("🚪"));
    assert.equal(told.length, 1);
    assert.ok(told[0]?.text.includes("it refuses a checkout that is paid"));
    assert.deepEqual(world.mails, []);

    world.pageLands = "/";
    await pumpOrders(NOW, "track");
    assert.equal(world.mails.length, 1);
  });

  it("hands the founder the mail to send once it has been tried for a day", async () => {
    openShop();
    const world = fakeWorld([paid("cs_ada")]);
    world.mailAnswer = 500;
    await pumpOrders(NOW, "read");
    store.updateLinkOrder(onlyOrder().id, {
      mail: { kind: "due", opened: true, tries: MAX_MAIL_TRIES - 1 },
    });
    await pumpOrders(NOW, "track");

    assert.equal(onlyOrder().mail?.kind, "failed");
    assert.deepEqual(cardTitles(), ["its buyer was not mailed"]);
    const [card] = cards();
    assert.ok(
      card?.state.kind === "blocked" &&
        card.state.ask.type === "action" &&
        card.state.ask.draft?.includes(`${PAGE}?session_id=cs_ada`),
    );
  });

  it("hands the founder the mail at once when Resend refuses it", async () => {
    openShop();
    const world = fakeWorld([paid("cs_ada")]);
    world.mailAnswer = 403;
    await pumpOrders(NOW, "read");
    await pumpOrders(NOW, "track");

    assert.equal(onlyOrder().mail?.kind, "failed");
    assert.deepEqual(cardTitles(), ["its buyer was not mailed"]);
  });

  it("gives a mail up only once the founder holds its card", async () => {
    openShop();
    const world = fakeWorld([paid("cs_ada")]);
    world.mailAnswer = 403;
    rmSync(tasksDir(), { force: true, recursive: true });
    const undo = refuseWritesUnder(tasksDir());
    await pumpOrders(NOW, "read");
    assert.equal(onlyOrder().mail?.kind, "due");

    undo();
    await pumpOrders(NOW, "track");
    assert.equal(onlyOrder().mail?.kind, "failed");
    assert.deepEqual(cardTitles(), ["its buyer was not mailed"]);
  });

  it("mails nobody for a test-mode sale", async () => {
    openShop({ livemode: false });
    const world = fakeWorld([paid("cs_test", { livemode: false })]);
    await pumpOrders(NOW, "read");

    assert.equal(onlyOrder().mail, undefined);
    assert.deepEqual(world.mails, []);
  });
});

describe("a subscription", () => {
  it("is kept with its order, and its buyer is mailed how to cancel", async () => {
    openShop({ subscription: SUBSCRIPTION });
    const world = fakeWorld([subscribed("cs_ada")]);
    await pumpOrders(NOW, "read");

    assert.partialDeepStrictEqual(onlyOrder().subscription, {
      endsAt: null,
      id: "sub_cs_ada",
      linkId: LINK,
      status: "active",
    });
    assert.ok(
      world.mails[0]?.text.includes(
        `It renews at $9.00 every month. To change your card or cancel, sign in with this email address:\n${PORTAL}`,
      ),
    );
  });

  it("is read again with the checkouts, and the room hears once when it was cancelled", async () => {
    openShop({ subscription: SUBSCRIPTION });
    const world = fakeWorld([subscribed("cs_ada")]);
    const endsAt = NOW_S + 10 * DAY_S;
    world.subscriptions.push({ cancel_at: endsAt, id: "sub_cs_ada", status: "active" });
    await pumpOrders(NOW, "read");
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");

    assert.equal(onlyOrder().subscription?.endsAt, endsAt * 1000);
    assert.equal(store.recentTeamMessages().filter((m) => m.text.startsWith("👋")).length, 1);
  });

  it("cards the founder for each renewal they owe a delivery, once, and for no first payment", async () => {
    const { renew, world } = owedEachMonth();
    renew("in_second");
    renew("in_third");
    await pumpOrders(NOW, "read");
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");

    assert.deepEqual(keptSessions(), ["cs_ada", "in_second", "in_third"]);
    assert.deepEqual(cardTitles(), ["deliver it", "deliver it", "deliver it"]);
    assert.equal(world.mails.length, 1);
  });

  it("reads its invoices again only once there is a new one, checkouts unread or not", async () => {
    const { renew, world } = owedEachMonth();
    await pumpOrders(NOW, "read");
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    assert.equal(world.invoiceReads, 1);

    renew("in_second");
    world.checkoutsAnswer = 500;
    await pumpOrders(NOW + 200 * DAY_S * 1000, "read");
    assert.deepEqual(keptSessions(), ["cs_ada", "in_second"]);
    assert.equal(world.invoiceReads, 2);
  });

  it("keeps reading while an invoice may still be paid, though a later one was", async () => {
    const { renew, world } = owedEachMonth();
    renew("in_declined", "open");
    renew("in_third");
    await pumpOrders(NOW, "read");
    assert.deepEqual(keptSessions(), ["cs_ada", "in_third"]);

    for (const invoice of world.invoices) {
      invoice.status = "paid";
    }

    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    assert.deepEqual(keptSessions(), ["cs_ada", "in_third", "in_declined"]);
  });

  it("still cards a renewal once the founder moved its buyer to another price", async () => {
    const { renew, world } = owedEachMonth();
    await pumpOrders(NOW, "read");

    for (const subscription of world.subscriptions) {
      subscription.moved = true;
    }

    renew("in_second");
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    assert.deepEqual(keptSessions(), ["cs_ada", "in_second"]);
  });

  it("still cards a known buyer's renewal, and stops them for a reset, while Stripe lists no subscriptions", async () => {
    const { renew, world } = owedEachMonth();
    await pumpOrders(NOW, "read");

    renew("in_second");
    world.listAnswer = 500;
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    assert.deepEqual(keptSessions(), ["cs_ada", "in_second"]);

    const left = (await switchOffBeforeReset()) ?? "";
    assert.deepEqual(world.cancelled, ["sub_cs_ada"]);
    assert.ok(left.includes('every subscription to "Pro plan"'));
  });

  it("stops one moved to another price before a reset, though its order says it was ending", async () => {
    openShop({ subscription: SUBSCRIPTION });
    const world = fakeWorld([subscribed("cs_ada")]);
    const ada = { cancel_at: NOW_S, id: "sub_cs_ada", moved: false, status: "active" };
    world.subscriptions.push(ada);
    await pumpOrders(NOW, "read");
    assert.equal(onlyOrder().subscription?.endsAt, NOW);

    world.subscriptions = [{ ...ada, cancel_at: null, moved: true }];
    assert.equal(await switchOffBeforeReset(), null);
    assert.deepEqual(world.cancelled, ["sub_cs_ada"]);

    world.subscriptions = [];
    const left = (await switchOffBeforeReset()) ?? "";
    assert.ok(left.includes('sub_cs_ada to "Pro plan"'));
  });

  it("reads its invoices again after a renewal could not be kept", async () => {
    const { renew } = owedEachMonth();
    await pumpOrders(NOW, "read");

    renew("in_second");
    rmSync(tasksDir(), { force: true, recursive: true });
    const undo = refuseWritesUnder(tasksDir());
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    assert.deepEqual(keptSessions(), ["cs_ada"]);

    undo();
    await pumpOrders(NOW + 2 * CHECKOUTS_READ_MS, "read");
    assert.deepEqual(keptSessions(), ["cs_ada", "in_second"]);
  });

  it("stops at the end of its period once its product retires", async () => {
    openShop({ subscription: SUBSCRIPTION });
    store.createProduct({ description: "the next idea", name: "Next" });
    const world = fakeWorld([subscribed("cs_ada")]);
    await pumpOrders(NOW, "read");
    await retireProduct("acme", "dud", null);
    await switchOffRetiredLinks();

    assert.deepEqual(world.cancelled, ["sub_cs_ada"]);
    assert.equal(onlyOrder().subscription?.endsAt, (NOW_S + 20 * DAY_S) * 1000);
    assert.deepEqual(cards(), []);
  });

  it("goes to the founder once when Stripe won't stop it", async () => {
    openShop({ subscription: SUBSCRIPTION });
    store.createProduct({ description: "the next idea", name: "Next" });
    const world = fakeWorld([subscribed("cs_ada")]);
    world.cancelAnswer = 403;
    await pumpOrders(NOW, "read");
    await retireProduct("acme", "dud", null);
    await switchOffRetiredLinks();

    assert.deepEqual(cardTitles(), ["stop its subscription"]);
    assert.equal(onlyOrder().subscription?.handedOver, true);
  });

  it("is handed over only once the founder holds its card", async () => {
    openShop({ subscription: SUBSCRIPTION });
    store.createProduct({ description: "the next idea", name: "Next" });
    const world = fakeWorld([subscribed("cs_ada")]);
    world.cancelAnswer = 403;
    await pumpOrders(NOW, "read");
    rmSync(tasksDir(), { force: true, recursive: true });
    const undo = refuseWritesUnder(tasksDir());
    await retireProduct("acme", "dud", null);
    assert.equal(onlyOrder().subscription?.handedOver, false);

    undo();
    await switchOffRetiredLinks();
    assert.deepEqual(cardTitles(), ["stop its subscription"]);
  });

  it("is asked for again while Stripe does not answer", async () => {
    openShop({ subscription: SUBSCRIPTION });
    store.createProduct({ description: "the next idea", name: "Next" });
    const world = fakeWorld([subscribed("cs_ada")]);
    world.cancelAnswer = 500;
    await pumpOrders(NOW, "read");
    await retireProduct("acme", "dud", null);
    assert.deepEqual(world.cancelled, []);

    world.cancelAnswer = 200;
    await switchOffRetiredLinks();
    assert.deepEqual(world.cancelled, ["sub_cs_ada"]);
    assert.deepEqual(cards(), []);
  });

  it("stops once its product retires though its checkout was never read, or goes to the founder", async () => {
    openShop({ subscription: SUBSCRIPTION });
    store.createProduct({ description: "the next idea", name: "Next" });
    const world = fakeWorld([subscribed("cs_ada")]);
    world.checkoutsAnswer = 403;
    world.subscriptions.push(
      { cancel_at: null, id: "sub_cs_ada", status: "active" },
      { cancel_at: NOW_S + DAY_S, id: "sub_ending", status: "active" },
    );
    await pumpOrders(NOW, "read");
    assert.deepEqual(world.cancelled, []);

    await retireProduct("acme", "dud", null);
    world.cancelAnswer = 403;
    await pumpOrders(NOW + CHECKOUTS_READ_MS, "read");
    await pumpOrders(NOW + 2 * CHECKOUTS_READ_MS, "read");
    assert.deepEqual(store.listOrders(), []);
    assert.equal(cardTitles().filter((t) => t === "Cancel subscription sub_cs_ada").length, 1);

    world.cancelAnswer = 200;
    await pumpOrders(NOW + 3 * CHECKOUTS_READ_MS, "read");
    assert.deepEqual(world.cancelled, ["sub_cs_ada"]);
  });

  it("stops before a reset, read from Stripe itself, naming one it could not stop", async () => {
    openShop({ subscription: SUBSCRIPTION });
    const world = fakeWorld([]);
    world.subscriptions.push(
      { cancel_at: null, id: "sub_unread", status: "active" },
      { cancel_at: null, id: "sub_over", status: "canceled" },
    );
    assert.equal(await switchOffBeforeReset(), null);
    assert.deepEqual(world.cancelled, ["sub_unread"]);

    world.cancelAnswer = 403;
    const left = (await switchOffBeforeReset()) ?? "";
    assert.ok(left.includes("These subscriptions still charge their buyers"));
    assert.ok(left.includes("sub_unread"));
  });
});
