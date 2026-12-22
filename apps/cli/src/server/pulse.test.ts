import { writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import * as store from "./store/store.ts";
import { companyFile } from "./paths.ts";
import { INBOX_READ_MS } from "./mail/email.ts";
import { PULSE_MS, pulse } from "./pulse.ts";
import { refuseWritesTo } from "./test-support/refused-writes.ts";
import { foundAcme, freshSave, hire } from "./test-support/save.ts";
import { answerFetch, interceptNetwork } from "./test-support/network.ts";
import { waitFor } from "@repo/test-support/wait-for";
import { faultReported } from "./test-support/reports.ts";

interceptNetwork();

const root = freshSave();

const BOOT = 1_000_000;
const HOUR = 3_600_000;

beforeEach(() => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: BOOT });
});

afterEach(() => {
  pulse.stop();
  mock.timers.reset();
});

describe("pulse.pulsingSince", () => {
  it("is null until the pulse starts and once it stops", () => {
    assert.equal(pulse.pulsingSince(Date.now()), null);
    pulse.start();
    assert.equal(pulse.pulsingSince(Date.now()), BOOT);
    pulse.stop();
    assert.equal(pulse.pulsingSince(Date.now()), null);
  });

  it("holds while the pulse keeps beating", () => {
    pulse.start();
    // WARNING: one beat a tick, since node's tick sets Date to its end before any timer fires.

    for (let beat = 0; beat < 10; beat += 1) {
      mock.timers.tick(PULSE_MS);
    }

    assert.equal(pulse.pulsingSince(Date.now()), BOOT);
  });

  it("is null on waking before the pulse beats again, then counts from that beat", () => {
    pulse.start();
    mock.timers.setTime(BOOT + HOUR);
    assert.equal(pulse.pulsingSince(Date.now()), null);
    mock.timers.tick(PULSE_MS);
    assert.equal(pulse.pulsingSince(Date.now()), BOOT + HOUR + PULSE_MS);
  });
});

describe("a pulse", () => {
  it("lands each product's and bet's numbers when the company's cannot write", async (t) => {
    writeFileSync(path.join(root, "vault.json"), JSON.stringify({ STRIPE_SECRET_KEY: "sk_pulse" }));
    foundAcme([hire("Priya")]);
    const productId = store.listProducts()[0]?.id ?? "";

    const bet = store.openBet({
      budgetUsd: 5,
      hypothesis: "a paid tier sells",
      metric: "revenue",
      productId,
      target: 20,
      title: "Paid tier",
      windowHours: 24,
    });

    const sale = {
      amount_captured: 700,
      amount_refunded: 0,
      captured: true,
      created: BOOT / 1000,
      currency: "usd",
      id: "ch_1",
      livemode: true,
      metadata: { bet: bet.id, product: productId },
      paid: true,
    };

    answerFetch((url: string) =>
      Promise.resolve(
        Response.json(url.includes("/v1/charges") ? { data: [sale] } : { total_count: 1 }),
      ),
    );
    const logged = t.mock.method(console, "error");
    const undo = refuseWritesTo(companyFile());

    try {
      pulse.now();
      await waitFor(() => assert.equal(store.getBet(bet.id)?.reading, 7));
      assert.ok(faultReported(logged, "company metrics"));
    } finally {
      undo();
      logged.mock.restore();
    }

    assert.equal(store.getProduct(productId)?.revenueUsd, 7);
    assert.equal(store.getCompany()?.revenueUsd, null);
  });

  it("does its other duties, and beats again, when one fails", async (t) => {
    writeFileSync(path.join(root, "vault.json"), JSON.stringify({ RESEND_API_KEY: "re_pulse" }));
    writeFileSync(
      path.join(root, "email.json"),
      JSON.stringify({ from: "Acme <a@acme.dev>", inbox: "s@acme.dev", since: 0 }),
    );
    foundAcme([hire("Priya")]);
    let asked = 0;
    answerFetch(() => {
      asked += 1;

      return Response.json({ message: "down" }, { status: 500 });
    });
    const logged = t.mock.method(console, "error", () => null);

    pulse.start();
    await waitFor(() => assert.ok(faultReported(logged, "inbox")));
    const first = asked;

    for (let at = 0; at < INBOX_READ_MS; at += PULSE_MS) {
      mock.timers.tick(PULSE_MS);
    }

    await waitFor(() => assert.ok(asked > first));
  });
});
