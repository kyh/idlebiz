import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { moveDir, writeJsonFile } from "../lib/fs.ts";
import { report } from "../lib/report.ts";
import {
  lastProposalFile,
  quietBetsFile,
  tasksDir,
  shippedDir,
  productsDir,
  retiredDir,
} from "../paths.ts";
import { archiveTo, heldIn, uniqueSlug } from "./slugs.ts";
import { continuationBrief } from "../prompts/briefs.ts";
import { isClosed } from "@repo/domain/bets";
import type { FounderWait } from "@repo/domain/bets";
import { RefusalError } from "../refusal.ts";
import type {
  ActionAsk,
  OpenTaskStatus,
  OrderCard,
  OrderCardSubject,
  RunOrigin,
  Task,
  TaskIn,
  TaskPriority,
  TaskProvenance,
  TaskState,
} from "@repo/domain/domain";
import { afterFailure, entering, taskIn } from "@repo/domain/domain";
import {
  current,
  isHistory,
  maybeCurrent,
  patchIn,
  recordIn,
  saveEmployee,
  saveRunState,
  saveTask,
  shelveClosed,
} from "./state.ts";
import type { ProposalEnd } from "./state.ts";
import { getEmployee, listShippedTasks, newestFirst } from "./employees.ts";
import { STOP_REASON, closeAsKilled, dropTask, dropWork, retune, stopOf } from "./bets.ts";
import { getProduct, isRetiredProduct, requireProduct } from "./products.ts";

interface NewTask {
  productId?: string | null;
  betId?: string | null;
  title: string;
  description?: string | null;
  priority?: TaskPriority;
  assigneeId?: string | null;
}

const addTask = (
  t: NewTask,
  provenance: TaskProvenance,
  state: TaskIn<"todo" | "queued" | "blocked">["state"],
  answers: string | null = null,
) => {
  const { tasks: list } = current();
  const now = Date.now();

  const id = uniqueSlug(
    t.title,
    list.map((x) => x.id),
    heldIn(tasksDir(), shippedDir()),
  );

  const task: Task = {
    answers,
    assigneeId: t.assigneeId ?? null,
    attempts: 0,
    betId: t.betId ?? null,
    completedAt: null,
    createdAt: now,
    description: t.description ?? null,
    id,
    priority: t.priority ?? "medium",
    productId: t.productId ?? null,
    title: t.title,
    ...provenance,
    ...entering(state, now),
  };

  saveTask(task);
  list.push(task);

  return task;
};

export const createTask = ({ origin, ...brief }: NewTask & { origin: RunOrigin }) =>
  addTask(brief, { origin }, { kind: "todo" });

/** An open task by id. Shipped work is history, not something to act on. */
export const getTask = (id: string) => maybeCurrent()?.tasks.find((task) => task.id === id) ?? null;

/** The company's open queue: everything not yet history, newest first. */
export const listOpenTasks = () => current().tasks.toSorted(newestFirst);

/** Open tasks by assignee and status, newest first. History is the shipping log's. */
export const queryTasks = (query: {
  assigneeId?: string | undefined;
  status?: readonly OpenTaskStatus[] | undefined;
}) => {
  const { assigneeId, status } = query;

  return listOpenTasks()
    .filter((t) => assigneeId === undefined || t.assigneeId === assigneeId)
    .filter((t) => status === undefined || status.some((s) => s === t.state.kind));
};

const SHIP_LINE_CHARS = 1500;

/** Every ship with something to say, newest first: the Products panel's log. */
export const shippingLog = () =>
  listShippedTasks()
    .filter(taskIn("done"))
    .flatMap(({ assigneeId, completedAt, createdAt, id, productId, state, title }) =>
      state.summary
        ? [
            {
              assigneeId,
              completedAt: completedAt ?? createdAt,
              id,
              productId,
              summary: state.summary.slice(0, SHIP_LINE_CHARS),
              title,
            },
          ]
        : [],
    )
    .toSorted((a, b) => b.completedAt - a.completedAt);

export const openTasksFor = (employeeId: string): Task[] =>
  maybeCurrent()?.tasks.filter((task) => task.assigneeId === employeeId) ?? [];

/**
 * The employee's latest proposal to end done, unless one they were asked for since is still
 * open: what came of the last time they were asked for the next bet.
 */
export const lastProposalDone = (employeeId: string) => {
  const { lastProposal: last, tasks } = current();

  if (last?.employeeId !== employeeId) {
    return null;
  }

  const askedSince = tasks.some(
    (t) => t.assigneeId === employeeId && t.origin === "propose" && t.createdAt > last.briefedAt,
  );

  return askedSince ? null : last;
};

/** When the last proposal to end done was filed, or null before one has. */
export const lastProposalFiledAt = (): number | null => current().lastProposal?.briefedAt ?? null;

/** Every ask of a bet's work still waiting on the founder. */
export const founderWaits = (): FounderWait[] =>
  current().tasks.flatMap(({ betId, completedAt, createdAt, state }) =>
    betId !== null && state.kind === "blocked"
      ? [{ askedAt: completedAt ?? createdAt, betId, step: state.ask.type === "action" }]
      : [],
  );

/** When the latest-briefed run to end done on a bet beside a waiting ask was briefed, by bet. */
export const betsQuietSince = (): ReadonlyMap<string, number> => current().quietBets;

const TASK_PRIORITY_ORDER = { high: 0, low: 2, medium: 1 } satisfies Record<TaskPriority, number>;

/** Queued tasks eligible to start now (a backoff retry waits for nextAttemptAt). */
export const listQueuedTasks = () => {
  const now = Date.now();

  const out = (maybeCurrent()?.tasks ?? []).filter((task) => {
    const { state } = task;

    return state.kind === "queued" && (state.nextAttemptAt === null || state.nextAttemptAt <= now);
  });

  return out.toSorted(
    (a, b) =>
      TASK_PRIORITY_ORDER[a.priority] - TASK_PRIORITY_ORDER[b.priority] ||
      a.createdAt - b.createdAt,
  );
};

const patchTask = (id: string, patch: Partial<Task>) =>
  patchIn(current().tasks, id, patch, saveTask);

const recordTask = (id: string, patch: Partial<Task>) =>
  recordIn(current().tasks, id, patch, saveTask);

/** How a run can leave its task: shipped, or waiting on the founder. Only an answer supersedes one. */
type SettledByRun = Extract<TaskState, { kind: "done" | "blocked" }>;

const LAST_SHIP_CHARS = 500;

const noteShip = (t: Task) => {
  if (t.state.kind !== "done" || !t.state.summary || !t.assigneeId || !getEmployee(t.assigneeId)) {
    return;
  }

  const lastShip = {
    summary: t.state.summary.slice(0, LAST_SHIP_CHARS),
    taskId: t.id,
    title: t.title,
  };

  recordIn(current().employees, t.assigneeId, { lastShip }, saveRunState);
};

const noteProposalDone = (t: Task, endedAt: number) => {
  if (t.origin !== "propose" || t.assigneeId === null) {
    return;
  }

  const last: ProposalEnd = { briefedAt: t.createdAt, employeeId: t.assigneeId, endedAt };
  current().lastProposal = last;

  try {
    writeJsonFile(lastProposalFile(), last);
  } catch (error) {
    report("note the last proposal", error);
  }
};

const noteBetQuiet = ({ betId, createdAt: briefedAt }: Task) => {
  const active = current();
  const waiting = new Set(founderWaits().map((w) => w.betId));

  if (betId === null || !waiting.has(betId)) {
    return;
  }

  const stillWaiting = [...active.quietBets].filter(([id]) => waiting.has(id));
  const quietSince = Math.max(briefedAt, active.quietBets.get(betId) ?? 0);
  active.quietBets = new Map([...stillWaiting, [betId, quietSince]]);

  try {
    writeJsonFile(quietBetsFile(), Object.fromEntries(active.quietBets));
  } catch (error) {
    report("note a quiet bet", error);
  }
};

const close = (
  taskId: string,
  state: SettledByRun | Extract<TaskState, { kind: "superseded" }>,
) => {
  const now = Date.now();
  const t = recordTask(taskId, entering(state, now));

  if (state.kind === "done") {
    noteProposalDone(t, now);
    noteBetQuiet(t);
  }

  if (isHistory(t) && shelveClosed(t)) {
    noteShip(t);
  }
};

const heldBy = (t: Task | null, runId: string) =>
  t && t.state.kind === "running" && t.state.runId === runId ? t : null;

/**
 * Null on a claim conflict or for anyone off the roster; reviving a dead task resets its retry
 * count. Refused for work whose bet or product stopped taking it, but for the founder's step on
 * a measuring bet: a dead letter there is no such step.
 */
export const claimTask = (taskId: string, employeeId: string) => {
  const t = getTask(taskId);

  if (!t || !getEmployee(employeeId)) {
    return null;
  }

  const { kind } = t.state;

  const claimable =
    t.origin !== "order" && (kind === "todo" || kind === "blocked" || kind === "dead");

  if (!claimable || (t.assigneeId !== null && t.assigneeId !== employeeId)) {
    return null;
  }

  const stop = stopOf(t);

  if (stop !== null && (stop !== "measuring" || kind === "dead")) {
    throw new RefusalError(
      `"${t.title}" won't run again: its ${STOP_REASON[stop]}, so a run would only bill what takes no more work. The lead can delegate it again under a live bet.`,
    );
  }

  const patch: Partial<Task> = {
    assigneeId: employeeId,
    state: { kind: "queued", lastError: null, nextAttemptAt: null },
  };

  if (kind === "dead") {
    patch.attempts = 0;
  }

  return patchTask(taskId, patch);
};

/**
 * Acquire execution lock: queued -> running, stamp runId. Null if lost race, backing off, waiting
 * on a product boot could not read, or dropped as work its bet or product no longer takes.
 */
export const lockTaskForRun = (taskId: string, runId: string) => {
  const t = getTask(taskId);

  if (!t || t.state.kind !== "queued") {
    return null;
  }

  if (t.state.nextAttemptAt !== null && t.state.nextAttemptAt > Date.now()) {
    return null;
  }

  if (t.productId !== null && getProduct(t.productId) === null && !isRetiredProduct(t.productId)) {
    return null;
  }

  const stop = stopOf(t);

  if (stop !== null && stop !== "measuring") {
    dropTask(taskId, STOP_REASON[stop], Date.now());

    return null;
  }

  return patchTask(taskId, entering({ kind: "running", runId }, Date.now()));
};

interface Dropped {
  kind: "dropped";
}

const droppedWhenStopped = (t: Task, attempts: number): Dropped | null => {
  const stop = stopOf(t);

  if (stop === null) {
    return null;
  }

  shelveClosed(
    recordTask(t.id, {
      attempts,
      ...entering({ kind: "dropped", reason: STOP_REASON[stop] }, Date.now()),
    }),
  );

  return { kind: "dropped" };
};

/**
 * The run settled: the task is done, or waits on the founder. Only the owning run may; null
 * when it no longer holds the lock. An ask on a closed bet or a retired product is dropped: an
 * answer would only bill what takes no more work. One on a measuring bet stays, since that step
 * may be what moves the number.
 */
export const settleTask = (taskId: string, runId: string, state: SettledByRun) => {
  const t = heldBy(getTask(taskId), runId);

  if (!t) {
    return null;
  }

  const stop = state.kind === "blocked" ? stopOf(t) : null;
  const dropped = stop !== null && stop !== "measuring" ? droppedWhenStopped(t, t.attempts) : null;

  if (dropped) {
    return dropped;
  }

  close(taskId, state);

  return state;
};

export const verdictOnFailure = (t: Task, lastError: string) => {
  const now = Date.now();
  const verdict = afterFailure(t.attempts, now);

  const task: Task =
    verdict.kind === "dead"
      ? { ...t, attempts: verdict.attempts, ...entering({ kind: "dead", lastError }, now) }
      : {
          ...t,
          attempts: verdict.attempts,
          state: { kind: "queued", lastError, nextAttemptAt: verdict.retryAt },
        };

  return { task, verdict };
};

/** A run failed: the task takes its next verdict. Only the owning run may; null when it no longer holds the lock. */
export const failTask = (taskId: string, runId: string, error: string) => {
  const t = heldBy(getTask(taskId), runId);

  if (!t) {
    return null;
  }

  const next = verdictOnFailure(t, error);
  const dropped = droppedWhenStopped(t, next.verdict.attempts);

  if (dropped) {
    return dropped;
  }

  recordTask(taskId, next.task);

  return next.verdict;
};

/**
 * A run parked through no fault of the task — a usage limit, the app quitting: back on
 * the queue from `until`, no attempt burned. Only the owning run may; null when it no
 * longer holds the lock. One carrying the founder's answer on a measuring bet stays too,
 * since that step may be what moves the number.
 */
export const parkTask = (
  taskId: string,
  runId: string,
  until: number,
  lastError: string,
): { kind: "parked" } | Dropped | null => {
  const t = heldBy(getTask(taskId), runId);

  if (!t) {
    return null;
  }

  const carriesAnswer = t.answers !== null && stopOf(t) === "measuring";
  const dropped = carriesAnswer ? null : droppedWhenStopped(t, t.attempts);

  if (dropped) {
    return dropped;
  }

  recordTask(taskId, { state: { kind: "queued", lastError, nextAttemptAt: until } });

  return { kind: "parked" };
};

/**
 * Hand the answer to a continuation on the same employee and session, then
 * shelve the ask as superseded by it. In that order, and the continuation already
 * queued: a crash after either write leaves an answer the next boot carries.
 */
export const resolveBlockedWithAnswer = (taskId: string, answer: string) => {
  const t = getTask(taskId);

  if (!t || t.origin === "order" || t.state.kind !== "blocked" || !t.assigneeId) {
    return null;
  }

  const next = addTask(
    {
      betId: t.betId,
      productId: t.productId,
      ...continuationBrief(t, t.state.ask, answer),
      assigneeId: t.assigneeId,
      priority: "high",
    },
    { origin: t.origin },
    { kind: "queued", lastError: null, nextAttemptAt: null },
    taskId,
  );

  close(taskId, { by: next.id, kind: "superseded" });

  return next;
};

/**
 * Main's card to the founder about an order, in the Inbox beside the team's asks. Null when one
 * about the same subject still waits, however it is titled, so a pump that finds the same
 * trouble again raises no second.
 */
export const raiseOrderCard = (subject: OrderCardSubject, title: string, ask: ActionAsk) => {
  const waiting = current().tasks.some(
    (t) =>
      t.origin === "order" && t.state.kind === "blocked" && isDeepStrictEqual(t.subject, subject),
  );

  return waiting
    ? null
    : addTask(
        { description: null, priority: "high", title },
        { origin: "order", subject },
        { ask, kind: "blocked", summary: null },
      );
};

/** The founder settled an order card: history, which no run carries on. Null for any other task. */
export const closeOrderCard = (taskId: string) => {
  const t = getTask(taskId);

  if (t?.origin !== "order" || t.state.kind !== "blocked") {
    return null;
  }

  const closed: OrderCard = { ...t, ...entering({ kind: "settled" }, Date.now()) };
  shelveClosed(recordTask(taskId, closed));

  return closed;
};

/** The product an employee is on: their latest task's, else the company's first. */
export const productOfEmployee = (employeeId: string) => {
  const emp = getEmployee(employeeId);

  if (!emp) {
    return null;
  }

  const [latest] = openTasksFor(employeeId).toSorted(newestFirst);
  const fromTask = latest?.productId ? getProduct(latest.productId) : null;

  return fromTask ?? maybeCurrent()?.products[0] ?? null;
};

/**
 * Retire a product: its live bets die with it, its waiting work is dropped,
 * and its package moves to retired/ whole, its code with it. The last
 * product cannot go — a company with none would be handed a fresh first product
 * at the next boot. Nor can one a teammate's run is working in: the move would
 * pull the tree out from under it, and a retry would land as company-level
 * work. `by` is the employee retiring it, whose own run is exempt; null is the
 * founder. Its listings, links and orders stay: main switches its links off at Stripe
 * (`switchOffRetiredLinks`), and every paid order still ships. Returns the bets it took down.
 */
export const killProduct = (productId: string, reason: string, by: string | null) => {
  const product = requireProduct(productId);
  const active = current();

  if (active.products.length === 1) {
    throw new RefusalError(
      `${product.name} is the only product — start its successor with create_product first.`,
    );
  }

  const busy = active.tasks.find(
    (t) => t.productId === productId && t.state.kind === "running" && t.assigneeId !== by,
  );

  if (busy) {
    const runner = busy.assigneeId === null ? null : getEmployee(busy.assigneeId);
    throw new RefusalError(
      `${runner?.name ?? "A teammate"} is mid-run on ${product.name} — kill its bets so no new work lands there, then retire it once they're idle.`,
    );
  }

  moveDir(path.join(productsDir(), productId), archiveTo(retiredDir(), productId));
  const now = Date.now();

  const killed = active.bets
    .filter((b) => b.productId === productId && !isClosed(b))
    .map((bet) => closeAsKilled(bet, `product retired: ${reason}`, now));

  if (killed.length > 0) {
    retune(active);
  }

  dropWork((t) => t.productId === productId, STOP_REASON.retired, now);
  active.products.splice(active.products.indexOf(product), 1);

  for (const e of active.employees) {
    saveEmployee(e, { onlyIfChanged: true });
  }

  return killed;
};
