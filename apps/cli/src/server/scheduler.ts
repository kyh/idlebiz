import { setTimeout as delay } from "node:timers/promises";
import { zeroUsage } from "@repo/agent-driver/events";
import type { AgentEvent } from "@repo/agent-driver/events";
import * as store from "./store/store.ts";
import { publishActivity } from "./company/activity.ts";
import { guarded, report } from "./lib/report.ts";
import { askBox } from "./agents/ask-box.ts";
import type { RunResult, RunTools, RunnerPool } from "./agents/runner-pool.ts";
import { announceBet, haltForBudget, ship } from "./company/actions.ts";
import { stripeInTestMode } from "./company/metrics.ts";
import { pulse } from "./pulse.ts";
import type { KeepAwake } from "./app/keep-awake.ts";
import { callTool } from "./tools/index.ts";
import type { Integrations, RunContext } from "./tools/define.ts";
import { RUN_COST_ESTIMATE_USD, allocate, isClosed } from "@repo/domain/bets";
import type { Allocation, Bet } from "@repo/domain/bets";
import { errorMessage, unreachable } from "@repo/domain/errors";
import { verbOf } from "./tool-specs.ts";
import {
  autonomousBrief,
  eventBrief,
  lessonsBrief,
  routineBrief,
  runPreamble,
} from "./prompts/briefs.ts";
import { wakeForEvents } from "./company/events.ts";
import { libraryPreamble } from "./prompts/library.ts";
import { libraryBrief } from "./company/library.ts";
import { memoryBrief } from "./company/memory.ts";
import { memoryPreamble } from "./prompts/memory.ts";
import { employeeMemoryDir, libraryDir } from "./paths.ts";
import type { Assignment, TaskBrief } from "./prompts/briefs.ts";
import {
  MAX_TASK_ATTEMPTS,
  hasRole,
  isLead,
  isOutOfBudget,
  isRoutineDue,
  taskIn,
} from "@repo/domain/domain";
import type { Company, Employee, RunOrigin, Task, TaskStatus } from "@repo/domain/domain";

const GLOBAL_CONCURRENCY_CAP = 3;

const FOUNDER_RESERVED_SLOTS = 1;
const BACKGROUND_CAPACITY = GLOBAL_CONCURRENCY_CAP - FOUNDER_RESERVED_SLOTS;

const AUTOPILOT_TICK_MS = 10_000;

const PROPOSAL_RETRY_MS = 15 * 60_000;

const SHUTDOWN_GRACE_MS = 2000;

const isWorking = (employeeId: string) => store.getEmployee(employeeId)?.status === "working";

const busy = (emp: Employee) =>
  store.openTasksFor(emp.id).some((t) => t.state.kind === "queued" || t.state.kind === "running");

const empName = (id: string) => store.getEmployee(id)?.name ?? "someone";

const SET_ENV_MARKS = ["set_env", verbOf("set_env")];

const TITLE_LINE_MAX = 160;

const titleLine = (title: string) => {
  const [first = ""] = title.trim().split(/[\r\n]/u, 1);
  const line = first.trimEnd();

  return line.length > TITLE_LINE_MAX ? `${line.slice(0, TITLE_LINE_MAX)}…` : line;
};

/**
 * What activity.jsonl keeps, for good, of a tool call's title, which codex makes the command line
 * itself, inlined secrets and all. A set_env call is named alone, judged on the whole title: its
 * value may sit before the verb, on an earlier line or past the cut.
 */
export const loggedToolName = (title: string) =>
  SET_ENV_MARKS.some((mark) => title.includes(mark)) ? "set_env" : titleLine(title);

const onAgentEvent = (runId: string, task: Task, emp: Employee, ev: AgentEvent) => {
  const at = { employeeId: emp.id, runId, taskId: task.id };

  switch (ev.type) {
    case "tool_start": {
      publishActivity({
        ...at,
        kind: "tool_call",
        message: loggedToolName(ev.title) || (ev.kind ?? "tool"),
        payload: { kind: ev.kind },
      });
      break;
    }

    case "message_end": {
      if (ev.text) {
        publishActivity({ ...at, kind: "message", message: ev.text.slice(0, 2000) });
      }

      break;
    }

    default: {
      return unreachable(ev);
    }
  }
};

const heartbeatBrief = (
  company: Company,
  emp: Employee,
  employees: Employee[],
  assignment: Assignment,
) =>
  autonomousBrief({
    assignment,
    bets: store.listBets(),
    company,
    employee: emp,
    employees,
    nameOf: empName,
    problems: store.listOpenTasks().filter(taskIn("dead")).slice(0, 5),
    products: store.listProducts(),
    room: store.recentTeamMessages(12),
    ships: store.recentShips(),
    stripeTestMode: stripeInTestMode(),
  });

const lastProposalIdle = (leaderId: string, now: number) => {
  const last = store.lastProposalDone(leaderId);

  if (last === null || now >= last.endedAt + PROPOSAL_RETRY_MS) {
    return false;
  }

  const briefed = last.briefedAt;

  const betNews = (bet: Bet) =>
    bet.createdAt > briefed || (isClosed(bet) && bet.state.closedAt > briefed);

  return (
    !store.listBets().some(betNews) && !store.listProducts().some((p) => p.createdAt > briefed)
  );
};

const closedSinceProposal = (): Bet[] => {
  const since = store.lastProposalFiledAt() ?? 0;

  return store.listBets().filter((bet) => isClosed(bet) && bet.state.closedAt > since);
};

const stepsWaiting = (betId: string) =>
  store
    .listOpenTasks()
    .filter(taskIn("blocked"))
    .flatMap(({ betId: on, state: { ask } }) =>
      on === betId && ask.type === "action" ? [ask.action] : [],
    );

const nextAllocation = (company: Company): Allocation => {
  const { leaderId } = company;
  const leadTasks = leaderId === null ? [] : store.openTasksFor(leaderId);

  return allocate(
    {
      bets: store.listBets(),
      busy: store.runsInFlight(),
      products: store.listProducts().map((p) => p.id),
      proposalIdle: leaderId !== null && lastProposalIdle(leaderId, Date.now()),
      proposalPending: leadTasks.some((t) => t.origin === "propose" && t.state.kind === "blocked"),
      quietSince: store.betsQuietSince(),
      runCostUsd: RUN_COST_ESTIMATE_USD,
      waits: store.founderWaits(),
    },
    store.allocationPolicy(),
  );
};

const admit = (company: Company) => {
  if (!isOutOfBudget(company)) {
    return true;
  }

  haltForBudget(company);

  return false;
};

const book = (task: Task, costUsd: number) => {
  if (costUsd <= 0) {
    return;
  }

  const before = store.getCompany();
  const after = store.recordSpend(costUsd);

  if (task.betId !== null) {
    store.recordBetSpend(task.betId, costUsd);
  }

  if (before && !isOutOfBudget(before) && isOutOfBudget(after)) {
    haltForBudget(after);
  }
};

const park = (task: Task, runId: string, until: number, why: string): TaskStatus =>
  store.parkTask(task.id, runId, until, why)?.kind === "dropped" ? "dropped" : "queued";

const settleRun = (
  runId: string,
  task: Task,
  emp: Employee,
  r: RunResult,
  at: { employeeId: string; runId: string; taskId: string },
): TaskStatus => {
  const o = r.outcome;

  switch (o.kind) {
    case "blocked": {
      const settled = store.settleTask(task.id, runId, {
        ask: o.ask,
        kind: "blocked",
        summary: r.summary || null,
      });

      return settled?.kind === "dropped" ? "dropped" : "blocked";
    }

    case "done": {
      store.settleTask(task.id, runId, { kind: "done", summary: r.summary || null });
      ship(task, at, r.summary);

      const unsettled =
        task.origin === "settle" && task.betId !== null
          ? store.closeUnsettledBet(task.betId, Date.now())
          : null;

      if (unsettled) {
        announceBet(unsettled);
      }

      return "done";
    }

    case "resting": {
      const status = park(task, runId, o.until, o.error);
      publishActivity({
        ...at,
        kind: "runner.resting",
        payload: { cause: o.cause, error: o.error, runner: emp.runner, until: o.until },
      });

      return status;
    }

    case "signedOut": {
      return park(task, runId, Date.now(), o.error);
    }

    case "interrupted": {
      return park(task, runId, Date.now(), "Interrupted by app quit");
    }

    case "failed": {
      const verdict = store.failTask(task.id, runId, o.error);

      if (verdict?.kind === "dropped") {
        return "dropped";
      }

      if (verdict?.kind === "dead") {
        publishActivity({
          ...at,
          kind: "task.dead",
          payload: { attempts: verdict.attempts, error: o.error },
        });

        return "dead";
      }

      if (verdict) {
        publishActivity({
          ...at,
          kind: "task.retry",
          payload: {
            attempts: verdict.attempts,
            error: o.error,
            maxAttempts: MAX_TASK_ATTEMPTS,
            retryAt: verdict.retryAt,
          },
        });
      }

      return "queued";
    }

    default: {
      return unreachable(o);
    }
  }
};

const finish = (runId: string, task: Task, emp: Employee, r: RunResult) => {
  const at = { employeeId: emp.id, runId, taskId: task.id };
  const status = settleRun(runId, task, emp, r, at);

  if (status !== "queued") {
    store.revokeApprovals(task.id);
  }

  store.noteRunEnd(emp.id, r.sessions);
  publishActivity({ ...at, kind: "status", message: status });

  return status;
};

/** What the scheduler needs of the thing that runs employees; the real one is `runnerPool`. */
export type EmployeeRunner = Pick<
  RunnerPool,
  "runTask" | "restingRunner" | "signedIn" | "pickRunner" | "runsSandboxed"
>;

/** What a task is filed with beside its brief and its assignee. */
type Filing = { origin: RunOrigin } & Pick<Task, "productId"> &
  Partial<Pick<Task, "betId" | "priority">>;

const workspaceOf = (task: Task, company: Company) => {
  const product = task.productId === null ? null : store.getProduct(task.productId);

  return product?.workspaceDir ?? company.workspaceDir;
};

interface Placement {
  readonly workspace: string;
  readonly exclusive: boolean;
}

interface InFlight extends Placement {
  readonly abort: AbortController;
  readonly settled: PromiseWithResolvers<void>;
}

class Scheduler {
  private readonly runs = new Map<string, InFlight>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private readonly runners: EmployeeRunner;
  private readonly awake: KeepAwake;
  private readonly integrations: Integrations;

  constructor(runners: EmployeeRunner, awake: KeepAwake, integrations: Integrations) {
    this.runners = runners;
    this.awake = awake;
    this.integrations = integrations;
  }

  start() {
    if (this.timer) {
      return;
    }

    this.stopped = false;
    this.timer = setInterval(() => this.onTick(), AUTOPILOT_TICK_MS);
    this.onTick();
  }

  private onTick() {
    guarded("judge bets", () => this.judgeBets());
    guarded("drain queue", () => this.tick());
    guarded("autopilot", () => this.tickAutopilot());
  }

  private judgeBets() {
    const company = store.getCompany();

    if (this.stopped || !company) {
      return;
    }

    const now = Date.now();

    for (const bet of store.judgeBets(now, pulse.pulsingSince(now))) {
      announceBet(bet);
    }
  }

  /** Stop scheduling; in-flight runs settle on their own. */
  stop() {
    this.stopped = true;

    if (this.timer) {
      clearInterval(this.timer);
    }

    this.timer = null;
  }

  /**
   * Stop scheduling, then abort what is in flight: each run settles as interrupted, and nothing
   * starts after it. Resolves once every run has settled, or at `graceMs` if one never does.
   */
  async shutdown(graceMs = SHUTDOWN_GRACE_MS) {
    this.stop();

    const settling = [...this.runs.values()].map(({ abort, settled }) => {
      abort.abort();

      return settled.promise;
    });

    await Promise.race([Promise.all(settling), delay(graceMs)]);
  }

  private fireDueRoutines(company: Company, employees: Employee[]) {
    const now = Date.now();

    for (const r of store.listRoutines()) {
      if (this.runs.size >= BACKGROUND_CAPACITY) {
        break;
      }

      if (!isRoutineDue(r, company.createdAt, now)) {
        continue;
      }

      const idle = employees.filter((e) => e.status === "idle" && this.canStart(e));
      const assignee = (r.role === null ? undefined : idle.find(hasRole(r.role))) ?? idle[0];

      if (!assignee) {
        continue;
      }

      try {
        store.markRoutineRun(r.id);
      } catch (error) {
        report(`mark routine ${r.id}`, error);
        continue;
      }

      this.file(assignee, routineBrief(r), {
        origin: "routine",
        productId: store.attentionProduct()?.id ?? null,
      });
    }
  }

  private fireEventWake(company: Company) {
    if (this.runs.size >= BACKGROUND_CAPACITY || company.leaderId === null) {
      return;
    }

    const lead = store.getEmployee(company.leaderId);

    if (!lead || lead.status !== "idle" || !this.canStart(lead) || busy(lead)) {
      return;
    }

    wakeForEvents(Date.now(), (events) => {
      const productId = events.find((e) => e.productId !== null)?.productId ?? null;
      this.file(lead, eventBrief(events), {
        origin: "event",
        productId: productId !== null && store.getProduct(productId) ? productId : null,
      });
    });
  }

  private canStart(emp: Employee) {
    return this.runners.signedIn(emp.runner) && this.runners.restingRunner(emp.runner) === null;
  }

  private tickAutopilot() {
    if (this.stopped) {
      return;
    }

    const company = store.getCompany();

    if (!company || !company.autopilot || !admit(company) || !this.runners.runsSandboxed()) {
      return;
    }

    const employees = store.listEmployees();
    this.fireDueRoutines(company, employees);
    this.fireEventWake(company);

    for (const emp of employees) {
      if (this.runs.size >= BACKGROUND_CAPACITY) {
        break;
      }

      if (emp.status !== "idle") {
        continue;
      }

      if (!this.canStart(emp)) {
        continue;
      }

      if (busy(emp)) {
        continue;
      }

      this.heartbeat(company, emp, employees);
    }
  }

  private heartbeat(company: Company, emp: Employee, employees: Employee[]) {
    const allocation = nextAllocation(company);

    if (allocation.kind === "wait" || (allocation.kind !== "work" && !isLead(company, emp))) {
      return;
    }

    if (allocation.kind === "propose") {
      const product = allocation.productId === null ? null : store.getProduct(allocation.productId);

      const assignment: Assignment = {
        charge: allocation.charge,
        kind: "propose",
        newProduct: allocation.newProduct,
        product,
        widen: allocation.widen,
      };

      this.file(emp, heartbeatBrief(company, emp, employees, assignment), {
        origin: "propose",
        productId: product?.id ?? null,
      });

      return;
    }

    const bet = store.getBet(allocation.betId);

    if (bet) {
      const assignment: Assignment =
        allocation.kind === "work"
          ? { bet, kind: "work", waiting: stepsWaiting(bet.id) }
          : { bet, kind: "settle" };

      const brief = heartbeatBrief(company, emp, employees, assignment);
      this.file(emp, brief, { betId: bet.id, origin: allocation.kind, productId: bet.productId });
    }
  }

  private toolsFor(employee: Employee, company: Company, run: RunContext["run"]): RunTools {
    const asks = askBox((ask) => {
      publishActivity({
        employeeId: employee.id,
        kind: "run.ask",
        payload: { ask },
        runId: run.runId,
        taskId: run.taskId,
      });
    });

    const ctx: RunContext = {
      ...this.integrations,
      asks,
      assign: (taskId, employeeId) => {
        this.enqueue(taskId, employeeId);
      },
      company,
      employee,
      run,
      runners: this.runners,
    };

    return { asks, call: (name, raw) => callTool(ctx, name, raw) };
  }

  /** File `brief` for `emp` and queue it, as `enqueue` does. */
  file(emp: Employee, brief: TaskBrief, filing: Filing) {
    const task = store.createTask({ ...filing, ...brief, assigneeId: emp.id });
    this.enqueue(task.id, emp.id);

    return task;
  }

  /**
   * Claim even at the budget cap so answered continuations remain queued; a
   * busy assignee picks it up on a later tick. Null only when the claim was lost.
   */
  enqueue(taskId: string, employeeId: string) {
    const claimed = store.claimTask(taskId, employeeId);

    if (!claimed) {
      return null;
    }

    return this.announce(claimed, employeeId);
  }

  /** Say a task already on the queue is there, and start it if there is room. */
  announce(task: Task, employeeId: string) {
    publishActivity({ employeeId, kind: "status", message: "queued", taskId: task.id });
    this.tick();

    return store.getTask(task.id) ?? task;
  }

  /**
   * Nothing starts until the sandbox holds: a run that cannot start sandboxed would fail, and spend one
   * of its task's attempts, for nothing the task did. The work waits on the queue meanwhile.
   */
  tick() {
    const company = store.getCompany();

    if (this.stopped || !company || !this.runners.runsSandboxed()) {
      return;
    }

    const queued = store.listQueuedTasks();

    const draining = new Set(
      queued
        .filter((t) => store.holdsApproval(t.id) && this.assigneeFree(t))
        .map((t) => workspaceOf(t, company)),
    );

    for (const task of queued) {
      if (this.runs.size >= GLOBAL_CONCURRENCY_CAP) {
        break;
      }

      if (this.runs.size >= BACKGROUND_CAPACITY && task.priority !== "high") {
        continue;
      }

      if (!this.assigneeFree(task)) {
        continue;
      }

      const placement: Placement = {
        exclusive: store.holdsApproval(task.id),
        workspace: workspaceOf(task, company),
      };

      if (this.admitsInto(placement, draining)) {
        guarded(`start task ${task.id}`, () => this.startRun(task, placement));
      }
    }
  }

  private assigneeFree(task: Task) {
    if (task.assigneeId === null || isWorking(task.assigneeId)) {
      return false;
    }

    const employee = store.getEmployee(task.assigneeId);

    return employee !== null && this.canStart(employee);
  }

  private admitsInto({ exclusive, workspace }: Placement, draining: ReadonlySet<string>) {
    const peers = [...this.runs.values()].filter((r) => r.workspace === workspace);

    if (exclusive) {
      return peers.length === 0;
    }

    return !draining.has(workspace) && !peers.some((r) => r.exclusive);
  }

  private startRun(task: Task, placement: Placement) {
    if (this.stopped) {
      return;
    }

    const employeeId = task.assigneeId;

    if (!employeeId) {
      return;
    }

    const employee = store.getEmployee(employeeId);
    const company = store.getCompany();

    if (!employee || !company) {
      return;
    }

    if (!admit(company)) {
      return;
    }

    const runId = crypto.randomUUID();
    const locked = store.lockTaskForRun(task.id, runId);

    if (!locked) {
      return;
    }

    store.setEmployeeStatus(employeeId, "working");

    const inFlight: InFlight = {
      ...placement,
      abort: new AbortController(),
      settled: Promise.withResolvers(),
    };

    this.runs.set(runId, inFlight);
    this.awake.hold(true);
    const at = { employeeId, runId, taskId: task.id };
    guarded(`announce run ${runId}`, () => {
      publishActivity({ ...at, kind: "run.start" });
      publishActivity({ ...at, kind: "status", message: "running" });
    });

    void this.run(runId, task, employee, company, inFlight);
  }

  private async run(
    runId: string,
    task: Task,
    employee: Employee,
    company: Company,
    { abort, settled, workspace }: InFlight,
  ) {
    let result: RunResult;

    try {
      result = await this.execute(runId, task, employee, company, workspace, abort.signal);
    } catch (error) {
      result = {
        outcome: { error: errorMessage(error), kind: "failed" },
        sessions: employee.sessions,
        summary: "",
        usage: zeroUsage(),
      };
    }

    guarded(`book run ${runId}`, () => book(task, result.usage.costUsd));
    const status = guarded(`settle run ${runId}`, () => finish(runId, task, employee, result));
    guarded(`free ${employee.id} after ${runId}`, () =>
      store.setEmployeeStatus(employee.id, "idle"),
    );
    this.runs.delete(runId);
    this.awake.hold(this.runs.size > 0);
    guarded(`end run ${runId}`, () => {
      publishActivity({
        employeeId: employee.id,
        kind: "run.end",
        payload: {
          costUsd: result.usage.costUsd,
          outcome: result.outcome,
          settled: status,
          summary: result.summary,
        },
        runId,
        taskId: task.id,
      });
    });
    settled.resolve();
    this.tick();
  }

  private execute(
    runId: string,
    task: Task,
    emp: Employee,
    company: Company,
    workspace: string,
    signal: AbortSignal,
  ) {
    const product = task.productId === null ? null : store.getProduct(task.productId);

    const known = [
      libraryPreamble(libraryDir(), libraryBrief()),
      memoryPreamble(employeeMemoryDir(emp.id), memoryBrief(emp.id)),
    ].join("\n\n");

    const lessons = task.origin === "propose" ? lessonsBrief(closedSinceProposal()) : null;

    const description = [runPreamble(product, company, known), lessons, task.description]
      .filter((part) => part !== null)
      .join("\n\n")
      .trim();

    return this.runners.runTask(
      emp,
      company,
      {
        answers: task.answers,
        description,
        id: task.id,
        title: task.title,
        workspace,
      },
      (ev: AgentEvent) => onAgentEvent(runId, task, emp, ev),
      this.toolsFor(emp, company, {
        betId: task.betId,
        origin: task.origin,
        productId: task.productId,
        runId,
        taskId: task.id,
      }),
      signal,
    );
  }
}

/**
 * A scheduler over any runner and integrations: tests script the runs and fake the keys' calls, the
 * app hands it the CLIs and the real ones. It holds the Mac awake exactly while a run is in flight,
 * so it is the blocker's only owner.
 */
export const createScheduler = (
  runners: EmployeeRunner,
  awake: KeepAwake,
  integrations: Integrations,
): Scheduler => new Scheduler(runners, awake, integrations);

export type { Scheduler };
