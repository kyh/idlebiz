import { createRouterClient } from "@orpc/server";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as store from "../store/store.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";
import { foundAcme, freshSave } from "../test-support/save.ts";
import { GUIDE_OFFER, WHOP_ACCOUNT, WHOP_KEY } from "../test-support/whop.ts";
import { WHOP_PERMISSIONS } from "../whop/key.ts";
import { unheardConnections } from "../test-support/stripe-cli.ts";
import { founderActions } from "./founder-actions.ts";
import { createPageRouter } from "./router.ts";

interceptNetwork();

freshSave();

const page = () =>
  createRouterClient(
    createPageRouter({
      connections: unheardConnections(),
      founder: founderActions({
        announce: (task) => task,
        enqueue: () => null,
        file: () => {
          throw new Error("these tests file nothing");
        },
      }),
      resetGame: () => Promise.resolve(),
    }),
  );

const acceptingWhop = (meanwhile: () => void = () => {}) => {
  answerFetch((url) => {
    if (!url.includes("/permissions")) {
      return Response.json({ id: WHOP_ACCOUNT, title: "Acme Guides" });
    }

    meanwhile();

    return Response.json({
      data: WHOP_PERMISSIONS.map((action) => ({ action, granted: true })),
    });
  });
};

describe("adding a Whop key", () => {
  it("takes back a yes to payments given before it covered Whop, once", async () => {
    foundAcme();
    store.setStandingSignOff("payments", true);
    store.setStandingSignOff("deploy", true);
    acceptingWhop();

    await page().whop.saveKey({ key: WHOP_KEY });
    assert.deepEqual(store.requireCompany().standingSignOffs, ["deploy"]);

    store.setStandingSignOff("payments", true);
    await page().whop.saveKey({ key: WHOP_KEY });
    assert.deepEqual(store.requireCompany().standingSignOffs, ["deploy", "payments"]);
  });
});

describe("a Whop key for another account", () => {
  it("is refused while the company sells on the first", async () => {
    foundAcme();
    store.recordWhopOffer({ ...GUIDE_OFFER, accountId: "biz_first" });
    acceptingWhop();
    await assert.rejects(page().whop.saveKey({ key: WHOP_KEY }), /paste a key made there/u);
    assert.deepEqual(await page().whop.keyStatus(), { state: "unset" });
  });

  it("is refused when the first offer is kept while the key is checked", async () => {
    foundAcme();
    acceptingWhop(() => {
      store.recordWhopOffer({ ...GUIDE_OFFER, accountId: "biz_first" });
    });
    await assert.rejects(page().whop.saveKey({ key: WHOP_KEY }), /paste a key made there/u);
  });
});

describe("the page's router", () => {
  it("keeps a fault the page raised in main's log, named as the page's, its stack after it", async (t) => {
    const logged = t.mock.method(console, "error");
    await page().app.fault({ message: "the panel broke", where: "crash-screen" });
    await page().app.fault({
      message: "it threw",
      stack: "boot@page.js:1:2",
      where: "office-boot",
    });
    assert.deepEqual(
      logged.mock.calls.map(({ arguments: [label, detail] }) => [String(label), String(detail)]),
      [
        ["[page:crash-screen]", "the panel broke"],
        ["[page:office-boot]", "it threw\nboot@page.js:1:2"],
      ],
    );
  });

  it("refuses a fault longer than the page clips one to, saying how long it may be", async () => {
    await assert.rejects(
      page().app.fault({ message: "x".repeat(501), where: "window" }),
      /Keep it to 500 characters or fewer\./u,
    );
  });
});
