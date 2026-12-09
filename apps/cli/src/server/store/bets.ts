import { writeJsonFile } from "../lib/fs.ts";
import { report } from "../lib/report.ts";
import { betsDir, policyFile } from "../paths.ts";
import { heldIn, uniqueSlug } from "./slugs.ts";
import {
  MAX_LIVE_BETS_PER_PRODUCT,
  claimsCollide,
  defaultLandingPath,
  dream,
  holdsItsPath,
  isClosed,
  judge,
  namedPathRefusal,
  productHasRoom,
  windowEnd,
} from "@repo/domain/bets";
import type { Bet } from "@repo/domain/bets";
import { RefusalError } from "../refusal.ts";
import type { Task } from "@repo/domain/domain";
import { entering } from "@repo/domain/domain";
import {
  current,
  maybeCurrent,
  patchIn,
  recordIn,
  saveBet,
  saveTask,
  shelveClosed,
} from "./state.ts";
import type { ActiveCompany } from "./state.ts";
import { isRetiredProduct, noSuchProduct } from "./products.ts";
import { addSpend } from "./company.ts";

export const listBets = () => [...current().bets] satisfies Bet[];

export const getBet = (id: string) => maybeCurrent()?.bets.find((bet) => bet.id === id) ?? null;

export const allocationPolicy = () => current().policy;

const patchBet = (id: string, patch: Partial<Bet>) => patchIn(current().bets, id, patch, saveBet);

/**
 * Open a bet, on a product with room for another. A users bet lands on its own
 * path unless it names one; a named path over the whole site or /b, or one
 * another bet holds, is refused, since it would count visitors this bet did not
 * bring.
 */
export const openBet = (
  input: {
    productId: string;
    title: string;
    hypothesis: string;
    target: number;
    budgetUsd: number;
    windowHours: number;
  } & ({ metric: "users"; landingPath: string | null } | { metric: "revenue" }),
) => {
  const active = current();
  const product = active.products.find((p) => p.id === input.productId);

  if (!product) {
    throw new RefusalError(noSuchProduct(input.productId));
  }

  if (!productHasRoom(active.bets, product.id)) {
    throw new RefusalError(
      `${product.name} already carries ${MAX_LIVE_BETS_PER_PRODUCT} live bets; wait for a verdict or kill one first.`,
    );
  }

  const refusal =
    input.metric === "users" && input.landingPath !== null
      ? namedPathRefusal(input.landingPath)
      : null;

  if (refusal !== null) {
    throw new RefusalError(refusal);
  }

  const id = uniqueSlug(
    input.title,
    active.bets.map((b) => b.id),
    heldIn(betsDir()),
  );

  const bet: Bet = {
    budgetUsd: input.budgetUsd,
    claim:
      input.metric === "users"
        ? { landingPath: input.landingPath ?? defaultLandingPath(id), metric: "users" }
        : { metric: "revenue" },
    createdAt: Date.now(),
    hypothesis: input.hypothesis.trim(),
    id,
    productId: product.id,
    readAt: null,
    reading: null,
    spentUsd: 0,
    state: { kind: "open" },
    target: input.target,
    title: input.title.trim(),
    windowHours: input.windowHours,
  };

  const rival = active.bets.find((b) => holdsItsPath(b) && claimsCollide(b, bet));

  if (rival?.claim.metric === "users") {
    const holds = isClosed(rival)
      ? "is closed, but its links still send visitors"
      : "already counts visitors";

    throw new RefusalError(
      `"${rival.title}" (${rival.id}) ${holds} under ${rival.claim.landingPath} on ${product.name}; a bet landing there too could not be told apart from it. Leave landingPath out to get a path of its own.`,
    );
  }

  saveBet(bet);
  active.bets.push(bet);

  return bet;
};

/**
 * What the pulse read for a live bet at `at`; a null keeps the last reading
 * through a provider failure. A quiet bet is not rewritten every pulse: the
 * time is stamped when the reading moves, and by the first read after a
 * measuring bet's window closed, which is the one the evaluator waits for.
 */
export const setBetReading = (betId: string, reading: number | null, at: number) => {
  const bet = getBet(betId);

  if (!bet || isClosed(bet) || reading === null) {
    return;
  }

  const { state, readAt } = bet;

  const firstSinceClose =
    state.kind === "measuring" && at >= state.until && (readAt === null || readAt < state.until);

  if (reading !== bet.reading || firstSinceClose) {
    patchBet(betId, { readAt: at, reading });
  }
};

export const recordBetSpend = (betId: string, costUsd: number) => {
  const bet = getBet(betId);

  if (bet) {
    recordIn(current().bets, betId, { spentUsd: addSpend(bet.spentUsd, costUsd) }, saveBet);
  }
};

/** Runs queued or running per bet: each will bill it, and none has yet. */
export const runsInFlight = () => {
  const counts = new Map<string, number>();

  for (const t of current().tasks) {
    if (t.betId !== null && (t.state.kind === "queued" || t.state.kind === "running")) {
      counts.set(t.betId, (counts.get(t.betId) ?? 0) + 1);
    }
  }

  return counts;
};

export const dropTask = (taskId: string, reason: string, now: number) => {
  shelveClosed(
    patchIn(current().tasks, taskId, entering({ kind: "dropped", reason }, now), saveTask),
  );
};

export const dropWork = (match: (t: Task) => boolean, reason: string, now: number) => {
  for (const t of current().tasks.filter(match)) {
    const { kind } = t.state;

    if (kind === "todo" || kind === "queued" || kind === "blocked" || kind === "dead") {
      try {
        dropTask(t.id, reason, now);
      } catch (error) {
        report(`drop task ${t.id}`, error);
      }
    }
  }
};

const BET_KILLED = "bet killed";

type Stop = "measuring" | "closed" | "retired";

export const STOP_REASON = {
  closed: "bet closed",
  measuring: "bet is measuring",
  retired: "product retired",
} satisfies Record<Stop, string>;

export const stopOf = (t: Task) => {
  const bet = t.betId === null ? null : getBet(t.betId);

  if (bet && bet.state.kind !== "open") {
    return (bet.state.kind === "measuring" ? "measuring" : "closed") satisfies Stop | null;
  }

  return (
    t.productId !== null && isRetiredProduct(t.productId) ? "retired" : null
  ) satisfies Stop | null;
};

export const retune = (active: ActiveCompany) => {
  const next = dream(active.policy, active.bets);

  if (next !== active.policy) {
    writeJsonFile(policyFile(), next);
    active.policy = next;
  }
};

const keptWhileMeasuring = (t: Task) =>
  t.state.kind === "blocked" || (t.answers !== null && t.state.kind !== "dead");

/** The work is shipped: stop spending and let the number answer. */
export const measureBet = (betId: string, now: number) => {
  const bet = getBet(betId);

  if (!bet || bet.state.kind !== "open") {
    throw new RefusalError(`no open bet "${betId}"`);
  }

  const measuring = patchBet(betId, { state: { kind: "measuring", until: windowEnd(bet, now) } });
  dropWork((t) => t.betId === betId && !keptWhileMeasuring(t), STOP_REASON.measuring, now);

  return measuring;
};

export const closeAsKilled = (bet: Bet, reason: string, now: number) =>
  patchBet(bet.id, { state: { closedAt: now, kind: "killed", moved: bet.reading, reason } });

/** Someone gives up on a bet before its window does. */
export const killBet = (betId: string, reason: string, now: number) => {
  const bet = getBet(betId);

  if (!bet || isClosed(bet)) {
    throw new RefusalError(`no live bet "${betId}"`);
  }

  const killed = closeAsKilled(bet, reason, now);
  dropWork((t) => t.betId === betId, BET_KILLED, now);
  retune(current());

  return killed;
};

const UNSETTLED = "spent out, and the lead's settle run neither measured nor killed it";

/**
 * A settle run ended done with its bet still open: the lead skipped the call, and briefing them
 * again would bill the bet another run on every tick. No window ran, so it closes unmeasured and
 * nothing learns from it. Null when the bet already left open.
 */
export const closeUnsettledBet = (betId: string, now: number) => {
  const bet = getBet(betId);

  if (bet?.state.kind !== "open") {
    return null;
  }

  const closed = patchBet(betId, {
    state: { closedAt: now, kind: "killed", moved: null, reason: UNSETTLED },
  });

  dropWork((t) => t.betId === betId, STOP_REASON.closed, now);

  return closed;
};

/**
 * Judge every live bet against the real numbers (see `judge` for `pulsingSince`); returns the ones
 * whose state changed. A verdict the save refuses is reported and leaves that bet as the disk has
 * it, to be judged again on the next tick, without holding back the others'.
 */
export const judgeBets = (now: number, pulsingSince: number | null) => {
  const active = current();
  const changed: Bet[] = [];

  for (const bet of active.bets) {
    const state = judge(bet, now, pulsingSince);

    if (state === bet.state) {
      continue;
    }

    try {
      changed.push(patchBet(bet.id, { state }));
    } catch (error) {
      report(`judge bet ${bet.id}`, error);
    }
  }

  const closed = new Set(changed.flatMap((b) => (isClosed(b) ? [b.id] : [])));

  if (closed.size > 0) {
    dropWork((t) => t.betId !== null && closed.has(t.betId), STOP_REASON.closed, now);

    try {
      retune(active);
    } catch (error) {
      report("retune policy", error);
    }
  }

  return changed;
};
