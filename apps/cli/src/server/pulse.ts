import * as store from "./store/store.ts";
import { publishActivity } from "./company/activity.ts";
import { switchOffRetiredLinks } from "./stripe/retired-links.ts";
import { guarded, report } from "./lib/report.ts";
import { fetchRealMetrics, stripeCredential } from "./company/metrics.ts";
import { DEPLOYS_READ_MS, watchDeploys } from "./company/events.ts";
import { INBOX_READ_MS, readInbox } from "./mail/email.ts";
import { CHECKOUTS_READ_MS } from "./orders/intake.ts";
import { ORDER_TRACK_MS, pumpOrders } from "./orders/pump.ts";
import type { OrderBeat } from "./orders/pump.ts";
import { noteStripeRead } from "./stripe/key.ts";
import { isClosed } from "@repo/domain/bets";

/** How often main asks the outside world what changed. */
export const PULSE_MS = 30_000;

const readMetrics = async () => {
  const company = store.getCompany();

  if (!company) {
    return;
  }

  const products = store.listProducts();
  const key = stripeCredential();

  const links = store.paymentLinks();

  if (
    key === null &&
    products.every((p) => p.vercel === null) &&
    !links.some(({ kind }) => kind === "whop")
  ) {
    return;
  }

  const bets = store.listBets().filter((b) => !isClosed(b));
  const snap = await fetchRealMetrics(key, products, bets, links);
  guarded("company metrics", () => store.setRealMetrics(snap));

  for (const product of products) {
    guarded(`metrics of ${product.id}`, () => {
      store.setProductMetrics(product.id, {
        revenue: snap.productRevenue.get(product.id) ?? null,
        users: snap.productUsers.get(product.id) ?? null,
      });
    });
  }

  for (const [betId, { reading, at }] of snap.betReadings) {
    guarded(`reading of ${betId}`, () => store.setBetReading(betId, reading, at));
  }

  if (key !== null && snap.stripe !== null) {
    noteStripeRead(key, snap.stripe);
  }

  publishActivity(
    { kind: "metrics.pulse", payload: { revenue: snap.revenue, users: snap.users } },
    { persist: false },
  );
};

const lastRun = new Map<string, number>();

const takeDue = (name: string, everyMs: number, at: number) => {
  const last = lastRun.get(name);

  if (last !== undefined && Math.abs(at - last) < everyMs) {
    return false;
  }

  lastRun.set(name, at);

  return true;
};

const orderBeatAt = (at: number): OrderBeat => {
  if (takeDue("order checkouts", CHECKOUTS_READ_MS, at)) {
    lastRun.set("order tracking", at);

    return "read";
  }

  return takeDue("order tracking", ORDER_TRACK_MS, at) ? "track" : "price";
};

interface Duty {
  name: string;
  everyMs: number;
  run: () => Promise<void>;
}

const DUTIES: readonly Duty[] = [
  { everyMs: 0, name: "metrics", run: readMetrics },
  { everyMs: 0, name: "retired links", run: switchOffRetiredLinks },
  { everyMs: DEPLOYS_READ_MS, name: "deploys", run: watchDeploys },
  { everyMs: INBOX_READ_MS, name: "inbox", run: readInbox },
  {
    everyMs: 0,
    name: "orders",
    run: async () => {
      const at = Date.now();
      await pumpOrders(at, orderBeatAt(at));
    },
  },
];

let inFlight = false;

const runDuties = async () => {
  if (inFlight) {
    return;
  }

  inFlight = true;

  for (const { everyMs, name, run } of DUTIES) {
    if (takeDue(name, everyMs, Date.now())) {
      try {
        await run();
      } catch (error) {
        report(name, error);
      }
    }
  }

  inFlight = false;
};

const BREAK_MS = 2 * PULSE_MS;

interface Streak {
  since: number;
  last: number;
}

let timer: ReturnType<typeof setInterval> | null = null;
let streak: Streak | null = null;

const unbrokenAt = (at: number) =>
  streak !== null && at - streak.last <= BREAK_MS ? streak : null;

const beat = () => {
  const at = Date.now();
  streak = { last: at, since: unbrokenAt(at)?.since ?? at };
  void runDuties();
};

/** Main's one clock on the outside world: every beat does each duty that is due, one after another. */
export const pulse = {
  now: () => {
    void runDuties();
  },
  /** Since when the pulse has asked the sources without a break, or null if it is not asking now: what a closed window's grace is counted on. */
  pulsingSince: (at: number) => unbrokenAt(at)?.since ?? null,
  /** Beat now and on every pulse: a window that closed while the app was off gets its fresh reading at once. */
  start: () => {
    if (timer) {
      return;
    }

    timer = setInterval(beat, PULSE_MS);
    beat();
  },
  stop: () => {
    if (timer) {
      clearInterval(timer);
    }

    timer = null;
    streak = null;
    lastRun.clear();
  },
};
