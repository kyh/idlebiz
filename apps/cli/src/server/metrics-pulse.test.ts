import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as store from "./store/store.ts";
import { PULSE_MS } from "./metrics.ts";
import { companyFile } from "./paths.ts";
import { metricsPulse } from "./metrics-pulse.ts";
import { refuseWritesTo } from "./test-support/refused-writes.ts";
import { foundAcme, freshSave, hire } from "./test-support/save.ts";
import { answerFetch, interceptNetwork } from "./test-support/network.ts";

interceptNetwork();

const root = freshSave();

const BOOT = 1_000_000;
const HOUR = 3_600_000;

beforeEach(() => {
  vi.useFakeTimers({ now: BOOT });
});

afterEach(() => {
  metricsPulse.stop();
  vi.useRealTimers();
});

describe("metricsPulse.pulsingSince", () => {
  it("is null until the pulse starts and once it stops", () => {
    expect(metricsPulse.pulsingSince(Date.now())).toBeNull();
    metricsPulse.start();
    expect(metricsPulse.pulsingSince(Date.now())).toBe(BOOT);
    metricsPulse.stop();
    expect(metricsPulse.pulsingSince(Date.now())).toBeNull();
  });

  it("holds while the pulse keeps beating", () => {
    metricsPulse.start();
    vi.advanceTimersByTime(10 * PULSE_MS);
    expect(metricsPulse.pulsingSince(Date.now())).toBe(BOOT);
  });

  it("is null on waking before the pulse beats again, then counts from that beat", () => {
    metricsPulse.start();
    vi.setSystemTime(BOOT + HOUR);
    expect(metricsPulse.pulsingSince(Date.now())).toBeNull();
    vi.advanceTimersByTime(PULSE_MS);
    expect(metricsPulse.pulsingSince(Date.now())).toBe(BOOT + HOUR + PULSE_MS);
  });
});

describe("a pulse", () => {
  it("lands each product's and bet's numbers when the company's cannot write", async () => {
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
    const logged = vi.spyOn(console, "error");
    const undo = refuseWritesTo(companyFile());

    try {
      metricsPulse.now();
      await vi.waitFor(() => expect(store.getBet(bet.id)?.reading).toBe(7));
      expect(logged).toHaveBeenCalledWith("[company metrics]", expect.anything());
    } finally {
      undo();
      logged.mockRestore();
    }

    expect(store.getProduct(productId)?.revenueUsd).toBe(7);
    expect(store.getCompany()?.revenueUsd).toBeNull();
  });
});
