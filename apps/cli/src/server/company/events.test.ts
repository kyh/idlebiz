import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EVENT_WAKE_COOLDOWN_MS } from "@repo/domain/company-events";
import {
  noteCompanyEvent,
  tokenRenewalsEnded,
  waitingEvents,
  wakeForEvents,
  watchDeploys,
} from "./events.ts";
import * as store from "../store/store.ts";
import { makeVercelProject, vercelTokenOf } from "../vercel/product-project.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";
import { foundAcme, freshSave } from "../test-support/save.ts";
import { fakeStripeCli } from "../test-support/stripe-cli.ts";
import { VERCEL, connectVercel } from "../test-support/tools.ts";

interceptNetwork();

const root = freshSave();
const cli = fakeStripeCli();

const deploys = (state: string, createdAt = 1000) => {
  answerFetch(() =>
    Promise.resolve(
      Response.json({ deployments: [{ createdAt, state, url: "acme-abc.vercel.app" }] }),
    ),
  );
};

const room = () => store.recentTeamMessages(50).map((m) => m.text);

const woken = (now: number) => {
  const wakes: string[][] = [];
  wakeForEvents(now, (events) => wakes.push(events.map((e) => e.id)));

  return wakes;
};

describe("the event feed", () => {
  it("hears of nothing before a company is founded", () => {
    noteCompanyEvent({ at: 0, id: "x", kind: "sale", productId: null, text: "Sold" });
    foundAcme();
    assert.equal(waitingEvents(), 0);
  });

  it("hands the waiting events to one wake, then waits out the cooldown", () => {
    foundAcme();
    noteCompanyEvent({ at: 0, id: "a", kind: "sale", productId: "acme", text: "Sold a" });

    assert.deepEqual(woken(1_000_000), [["a"]]);
    assert.equal(waitingEvents(), 0);

    noteCompanyEvent({ at: 0, id: "b", kind: "sale", productId: "acme", text: "Sold b" });
    assert.deepEqual(woken(1_000_001), []);
    assert.deepEqual(woken(1_000_000 + EVENT_WAKE_COOLDOWN_MS), [["b"]]);
  });
});

describe("watchDeploys", () => {
  it("reports a product's failed production deploy once, to the room and the feed", async () => {
    foundAcme();
    connectVercel(root);
    store.setProductVercel("acme", VERCEL);
    deploys("ERROR");

    await watchDeploys();
    await watchDeploys();

    assert.equal(waitingEvents(), 1);
    assert.equal(room().filter((t) => t.includes("deploy failed")).length, 1);
  });

  it("says nothing of a deploy that is ready", async () => {
    foundAcme();
    connectVercel(root);
    store.setProductVercel("acme", { ...VERCEL, projectId: "prj_ready" });
    deploys("READY");

    await watchDeploys();

    assert.equal(waitingEvents(), 0);
  });

  it("renews a token Vercel turns away, again after a failure, and not for good", async () => {
    foundAcme();
    await makeVercelProject({ id: "acme" });
    answerFetch(() => Response.json({ error: { message: "forbidden" } }, { status: 403 }));
    const rotations = () => cli.calls().filter((call) => call.startsWith("rotate")).length;

    cli.refuse("status", { code: "NETWORK", message: "Stripe is unreachable" });
    await watchDeploys();
    await tokenRenewalsEnded();
    assert.equal(rotations(), 0);

    for (const expected of [1, 2, 2]) {
      const held = vercelTokenOf("acme");
      await watchDeploys();
      await watchDeploys();
      assert.equal(vercelTokenOf("acme"), held);
      await tokenRenewalsEnded();
      assert.equal(rotations(), expected);
    }

    assert.equal(vercelTokenOf("acme"), "site-acme-token-2");
  });
});
