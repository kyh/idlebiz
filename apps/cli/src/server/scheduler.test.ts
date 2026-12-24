import { once } from "node:events";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { zeroUsage } from "@repo/agent-driver/events";
import type { ActivityEvent } from "@repo/domain/activity";
import { EVENT_WAKE_COOLDOWN_MS } from "@repo/domain/company-events";
import { MAX_TASK_ATTEMPTS } from "@repo/domain/domain";
import type { BlockedAsk, Budget, BusinessTypeId, RunOrigin, Task } from "@repo/domain/domain";
import { RefusalError } from "./refusal.ts";
import type { RunResult, RunTools } from "./agents/runner-pool.ts";
import { keepAwake } from "./app/keep-awake.ts";
import type { KeepAwake } from "./app/keep-awake.ts";
import type { EmployeeRunner } from "./scheduler.ts";
import * as store from "./store/store.ts";
import {
  activityFile,
  companyFile,
  taskFile,
  tasksDir,
  betFile,
  routineFile,
  shippedDir,
} from "./paths.ts";
import { activityEvents } from "./company/activity.ts";
import { createScheduler, loggedToolName } from "./scheduler.ts";
import { founderActions } from "./page/founder-actions.ts";
import { setAutopilot } from "./company/actions.ts";
import { noteCompanyEvent, waitingEvents } from "./company/events.ts";
import { unaskedIntegrations } from "./test-support/integrations.ts";
import { refuseWritesTo, refuseWritesUnder } from "./test-support/refused-writes.ts";
import { foundAcme, freshSave, hire } from "./test-support/save.ts";
import { waitFor } from "@repo/test-support/wait-for";
import { faultReported } from "./test-support/reports.ts";

const root = freshSave();

const NAMES = ["Priya", "Mae", "Sam", "Ana"];

const asleep: KeepAwake = { hold: () => {} };

const fakeShell = () => {
  const told: boolean[] = [];

  return {
    holding: () => told.at(-1) === true,
    tell: (on: boolean) => {
      told.push(on);
    },
    told,
  };
};

const UNCAPPED: Budget = { mode: "infinite" };

const found = (budget: Budget = UNCAPPED, businessType: BusinessTypeId = "software") =>
  foundAcme(
    NAMES.map((name) => hire(name, "Engineer", name === "Ana" ? "codex" : "claude")),
    { budget, businessType },
  );

const done = (costUsd = 0): RunResult => ({
  outcome: { kind: "done" },
  sessions: [],
  summary: "shipped it",
  usage: { ...zeroUsage(), costUsd },
});

const SESSION = {
  id: "session-1",
  instructionsDigest: "told",
  taskId: "work",
  workspace: "/save/workspace",
};

const interrupted: RunResult = { ...done(), outcome: { kind: "interrupted" } };

const scripted = () => {
  const running = new Map<string, (result: RunResult) => void>();
  const tools = new Map<string, RunTools>();
  const resting = new Set<string>();
  const signedOut = new Set<string>();
  const sandbox = { holds: true };
  const told = new Map<string, string>();
  let started = 0;

  const driver: EmployeeRunner = {
    pickRunner: () => "claude",
    restingRunner: (runner) => (resting.has(runner) ? Date.now() + 60_000 : null),
    runTask: (emp, _company, task, _onEvent, runTools, signal) =>
      // oxlint-disable-next-line promise/avoid-new -- the test resolves it by hand
      new Promise<RunResult>((resolve) => {
        started += 1;
        running.set(emp.id, resolve);
        tools.set(emp.id, runTools);
        told.set(emp.id, task.description);
        signal.addEventListener("abort", () => resolve(interrupted), { once: true });
      }),
    runsSandboxed: () => sandbox.holds,
    signedIn: (runner) => !signedOut.has(runner),
  };

  return { driver, resting, running, sandbox, signedOut, started: () => started, told, tools };
};

const queue = (employeeId: string, priority: Task["priority"] = "medium") => {
  const task = store.createTask({
    assigneeId: employeeId,
    origin: "founder",
    priority,
    title: `Work for ${employeeId}`,
  });

  store.claimTask(task.id, employeeId);

  return task;
};

const kindOf = (task: Task) => store.getTask(task.id)?.state.kind;

const runEnds = () => {
  const ended: ActivityEvent[] = [];

  const listen = (e: ActivityEvent) => {
    if (e.kind === "run.end") {
      ended.push(e);
    }
  };

  activityEvents.on("activity", listen);

  return { ended, stop: () => activityEvents.off("activity", listen) };
};

it("ignores queue drains after stop and resumes admission only after start", () => {
  found({ capUsd: 0, mode: "capped" });
  const task = queue("priya");
  const drain = createScheduler(scripted().driver, asleep, unaskedIntegrations);

  drain.stop();
  drain.tick();

  assert.equal(store.getCompany()?.autopilot, true);
  assert.equal(kindOf(task), "queued");

  drain.start();

  assert.equal(store.getCompany()?.autopilot, false);
  assert.equal(kindOf(task), "queued");
  assert.equal(store.getEmployee("priya")?.status, "idle");
  drain.stop();
});

it("files the founder's pings at the cap, to run once the cap is raised", () => {
  found({ capUsd: 0, mode: "capped" });
  const { driver, started } = scripted();
  const drain = createScheduler(driver, asleep, unaskedIntegrations);
  const founder = founderActions(drain);
  drain.start();

  founder.directEmployee("priya", "daily standup");
  founder.founderMessage("@mae hello");

  assert.deepEqual(
    store.listQueuedTasks().map((t) => t.assigneeId),
    ["priya", "mae"],
  );
  assert.equal(started(), 0);

  store.setBudget(UNCAPPED);
  drain.tick();

  assert.equal(started(), 2);
  drain.stop();
});

it("refuses to start autopilot while the office is out of budget", () => {
  found({ capUsd: 0, mode: "capped" });
  const drain = createScheduler(scripted().driver, asleep, unaskedIntegrations);
  drain.start();

  assert.throws(() => setAutopilot(true), RefusalError);
  assert.equal(store.getCompany()?.autopilot, false);

  store.setBudget(UNCAPPED);
  assert.equal(setAutopilot(true).autopilot, true);
  drain.stop();
});

const refuseRunStart = (e: ActivityEvent) => {
  if (e.kind === "run.start") {
    throw new Error("disk full");
  }
};

describe("keeping the Mac awake", () => {
  it("still runs, and lets go, when a run's start cannot be announced", async (t) => {
    found();
    const { driver, running } = scripted();
    const power = fakeShell();
    const drain = createScheduler(driver, keepAwake(power.tell), unaskedIntegrations);
    activityEvents.on("activity", refuseRunStart);
    const logged = t.mock.method(console, "error");
    queue("priya");

    try {
      drain.tick();
    } finally {
      activityEvents.off("activity", refuseRunStart);
      logged.mock.restore();
    }

    assert.equal(running.size, 1);
    assert.equal(power.holding(), true);

    running.get("priya")?.(done());
    await waitFor(() => assert.equal(power.holding(), false));
  });

  it("holds the Mac awake once while any run is in flight and lets go when the last ends", async () => {
    found();
    const { driver, running } = scripted();
    const power = fakeShell();
    const drain = createScheduler(driver, keepAwake(power.tell), unaskedIntegrations);
    queue("priya");
    queue("mae");

    drain.tick();
    assert.equal(running.size, 2);
    assert.equal(power.holding(), true);

    running.get("priya")?.(done());
    await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));
    assert.equal(power.holding(), true);

    running.get("mae")?.(done());
    await waitFor(() => assert.equal(power.holding(), false));
    assert.deepEqual(power.told, [true, false]);
  });

  it("lets go when a run throws, and when a shutdown aborts one", async () => {
    found();
    const power = fakeShell();

    const broken: EmployeeRunner = {
      ...scripted().driver,
      runTask: () => Promise.reject(new Error("spawn failed")),
    };

    queue("priya");
    createScheduler(broken, keepAwake(power.tell), unaskedIntegrations).tick();
    await waitFor(() => assert.deepEqual(power.told, [true, false]));

    const drain = createScheduler(scripted().driver, keepAwake(power.tell), unaskedIntegrations);
    queue("mae");
    drain.tick();
    assert.equal(power.holding(), true);
    await drain.shutdown();
    assert.equal(power.holding(), false);
  });
});

describe("draining the queue", () => {
  it("keeps a slot back for the founder", () => {
    found();
    const { driver, running } = scripted();
    const drain = createScheduler(driver, asleep, unaskedIntegrations);
    const background = ["priya", "mae", "sam"].map((id) => queue(id));

    drain.tick();
    drain.tick();

    assert.deepEqual(background.map(kindOf), ["running", "running", "queued"]);
    assert.equal(running.size, 2);
  });

  it("gives the reserved slot to the founder's request", () => {
    found();
    const { driver } = scripted();
    const drain = createScheduler(driver, asleep, unaskedIntegrations);
    queue("priya");
    queue("mae");
    const urgent = queue("ana", "high");
    const waiting = queue("sam");

    drain.tick();

    assert.equal(kindOf(urgent), "running");
    assert.equal(kindOf(waiting), "queued");
  });

  it("starts the next task when one cannot be locked, and retries it next tick", (t) => {
    found();
    const drain = createScheduler(scripted().driver, asleep, unaskedIntegrations);
    const stuck = queue("priya", "high");
    const next = queue("mae");
    const undo = refuseWritesTo(taskFile(stuck.id));
    const logged = t.mock.method(console, "error");

    try {
      assert.doesNotThrow(() => drain.tick());
      assert.ok(faultReported(logged, `start task ${stuck.id}`));
    } finally {
      undo();
      logged.mock.restore();
    }

    assert.equal(store.getEmployee("priya")?.status, "idle");
    assert.equal(kindOf(stuck), "queued");
    assert.equal(kindOf(next), "running");

    drain.tick();

    assert.equal(kindOf(stuck), "running");
  });

  it("runs every step of the timer's tick past a fault in one", (t) => {
    found();

    const drain = createScheduler(
      {
        ...scripted().driver,
        restingRunner: () => {
          throw new Error("disk full");
        },
      },
      asleep,
      unaskedIntegrations,
    );

    queue("priya");
    const logged = t.mock.method(console, "error");

    try {
      assert.doesNotThrow(() => drain.start());
      assert.ok(faultReported(logged, "drain queue"));
      assert.ok(faultReported(logged, "autopilot"));
    } finally {
      drain.stop();
      logged.mock.restore();
    }
  });

  it("starts nothing on a runner that is resting", () => {
    found();
    const { driver, resting } = scripted();
    resting.add("codex");
    const parked = queue("ana");
    const free = queue("priya");

    createScheduler(driver, asleep, unaskedIntegrations).tick();

    assert.equal(kindOf(parked), "queued");
    assert.equal(kindOf(free), "running");
  });

  it("starts nothing on a runner no sign-in found, so its work spends no attempt", () => {
    found();
    const { driver, signedOut } = scripted();
    signedOut.add("codex");
    const parked = queue("ana");
    const free = queue("priya");

    createScheduler(driver, asleep, unaskedIntegrations).tick();

    assert.equal(kindOf(parked), "queued");
    assert.equal(kindOf(free), "running");
  });

  it("leaves capped work queued without spinning on its first task", () => {
    const sandboxed = createScheduler(
      {
        pickRunner: () => "claude",
        restingRunner: () => null,
        runTask: () => Promise.reject(new Error("no run starts past the cap")),
        runsSandboxed: () => true,
        signedIn: () => true,
      },
      asleep,
      unaskedIntegrations,
    );

    foundAcme([], { budget: { capUsd: 0, mode: "capped" } });
    const employee = store.createEmployee({ ...hire("Priya"), deskIndex: 0 });
    const teammate = store.createEmployee({ ...hire("Sana"), deskIndex: 0 });
    const task = store.createTask({ origin: "founder", title: "First task" });
    const next = store.createTask({ origin: "founder", title: "Next task" });
    store.claimTask(task.id, employee.id);
    store.claimTask(next.id, teammate.id);

    sandboxed.tick();

    assert.equal(store.getCompany()?.autopilot, false);
    assert.deepEqual(
      store.listQueuedTasks().map((queued) => queued.id),
      [task.id, next.id],
    );
    assert.equal(store.getEmployee(employee.id)?.status, "idle");
    assert.equal(store.getEmployee(teammate.id)?.status, "idle");
  });
});

describe("a sandbox the boot check refuses", () => {
  it("starts and files nothing, so no task spends an attempt, until the sandbox holds", () => {
    found();
    const { driver, sandbox, started } = scripted();
    sandbox.holds = false;
    const drain = createScheduler(driver, asleep, unaskedIntegrations);
    const task = queue("priya");

    drain.start();

    for (let tick = 0; tick <= MAX_TASK_ATTEMPTS; tick += 1) {
      drain.tick();
    }

    drain.stop();

    assert.equal(started(), 0);
    assert.partialDeepStrictEqual(store.getTask(task.id), {
      attempts: 0,
      state: { kind: "queued" },
    });
    assert.equal(store.listOpenTasks().length, 1);

    sandbox.holds = true;
    drain.start();
    drain.stop();

    assert.equal(kindOf(task), "running");
  });
});

describe("assigning", () => {
  it("refuses a task that cannot be claimed", () => {
    found();
    const task = queue("priya");
    const founder = founderActions(createScheduler(scripted().driver, asleep, unaskedIntegrations));

    assert.throws(() => founder.assign(task.id, "mae"), RefusalError);
    assert.equal(store.getTask(task.id)?.assigneeId, "priya");
  });

  it("lets a fault while queuing reach the caller", () => {
    found();
    const { driver } = scripted();

    const founder = founderActions(
      createScheduler(
        {
          ...driver,
          restingRunner: () => {
            throw new Error("disk full");
          },
        },
        asleep,
        unaskedIntegrations,
      ),
    );

    assert.throws(() => founder.directEmployee("priya", "ship it"), /disk full/u);
  });
});

const runOne = async (result: RunResult, betId: string | null = null) => {
  const company = found();
  const { driver, running } = scripted();

  const task = store.createTask({
    assigneeId: "priya",
    betId,
    origin: "founder",
    title: "Work",
  });

  store.claimTask(task.id, "priya");
  createScheduler(driver, asleep, unaskedIntegrations).tick();
  running.get("priya")?.(result);
  await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));

  return { company, task };
};

describe("settling a run", () => {
  it("ships finished work, frees the employee and ends the run once", async () => {
    const runs = runEnds();
    const { task } = await runOne(done(0.5));
    runs.stop();
    assert.equal(store.getTask(task.id), null);
    assert.partialDeepStrictEqual(store.getCompany(), { ships: 1, spentUsd: 0.5 });
    assert.equal(runs.ended.length, 1);
    assert.partialDeepStrictEqual(runs.ended, [{ payload: { costUsd: 0.5 }, taskId: task.id }]);
  });

  it("bills the run to the bet it worked for", async () => {
    found();
    const [product] = store.listProducts();

    const bet = store.openBet({
      budgetUsd: 5,
      hypothesis: "a post brings visitors",
      landingPath: null,
      metric: "users",
      productId: product?.id ?? "",
      target: 50,
      title: "Launch post",
      windowHours: 24,
    });

    const { driver, running } = scripted();

    const task = store.createTask({
      assigneeId: "priya",
      betId: bet.id,
      origin: "work",
      title: "Post it",
    });

    store.claimTask(task.id, "priya");
    createScheduler(driver, asleep, unaskedIntegrations).tick();
    running.get("priya")?.(done(1.25));
    await waitFor(() => assert.equal(store.getBet(bet.id)?.spentUsd, 1.25));
  });

  it("books the spend, frees the employee and ends the run when the settle cannot write", async (t) => {
    found();
    const { driver, running } = scripted();
    const task = queue("priya");
    createScheduler(driver, asleep, unaskedIntegrations).tick();
    const undo = refuseWritesTo(taskFile(task.id));
    const logged = t.mock.method(console, "error");
    const runs = runEnds();

    try {
      running.get("priya")?.(done(0.5));
      await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));
      assert.equal(logged.mock.callCount(), 1);
    } finally {
      undo();
      logged.mock.restore();
      runs.stop();
    }

    assert.notEqual(kindOf(task), "running");
    assert.equal(store.getCompany()?.spentUsd, 0.5);
    assert.equal(runs.ended.length, 1);
    assert.partialDeepStrictEqual(runs.ended, [
      { payload: { outcome: { kind: "done" } }, taskId: task.id },
    ]);
  });

  it("settles the run and frees the employee when the spend cannot write", async (t) => {
    found();
    const { driver, running } = scripted();
    const task = queue("priya");
    createScheduler(driver, asleep, unaskedIntegrations).tick();
    const logged = t.mock.method(console, "error");
    const undo = refuseWritesTo(companyFile());

    try {
      running.get("priya")?.(done(0.5));
      await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));
      assert.ok(
        logged.mock.calls.some(
          ({ arguments: [label, detail] }) =>
            String(label).includes("book run") && detail instanceof Error,
        ),
      );
    } finally {
      undo();
      logged.mock.restore();
    }

    assert.notEqual(kindOf(task), "running");
    assert.equal(store.getCompany()?.spentUsd, 0.5);

    store.setAutopilot(false);
    store.initStore();

    assert.partialDeepStrictEqual(store.getCompany(), { ships: 1, spentUsd: 0.5 });
  });

  it("holds a task that asked the founder something", async () => {
    const { task } = await runOne({
      ...done(),
      outcome: { ask: { question: "Ship it?", type: "question" }, kind: "blocked" },
    });

    assert.partialDeepStrictEqual(store.getTask(task.id)?.state, { kind: "blocked" });
  });

  it("queues a failed run to retry, one attempt spent", async () => {
    const { task } = await runOne({ ...done(), outcome: { error: "boom", kind: "failed" } });
    assert.partialDeepStrictEqual(store.getTask(task.id), {
      attempts: 1,
      state: { kind: "queued", lastError: "boom" },
    });
  });

  it("parks a rate-limited run without spending an attempt", async () => {
    const until = Date.now() + 60_000;

    const { task } = await runOne({
      ...done(),
      outcome: { cause: "usage-limit", error: "usage limit", kind: "resting", until },
    });

    assert.partialDeepStrictEqual(store.getTask(task.id), {
      attempts: 0,
      state: { kind: "queued", nextAttemptAt: until },
    });
  });

  it("parks a run its provider refused access to, spending no attempt, and tells the founder why", async () => {
    const until = Date.now() + 60_000;
    const error = "Your organization must verify before using the API.";
    const heard: ActivityEvent[] = [];
    const listen = (e: ActivityEvent) => heard.push(e);
    activityEvents.on("activity", listen);

    try {
      const { task } = await runOne({
        ...done(),
        outcome: { cause: "access-denied", error, kind: "resting", until },
      });

      assert.partialDeepStrictEqual(store.getTask(task.id), {
        attempts: 0,
        state: { kind: "queued", nextAttemptAt: until },
      });
    } finally {
      activityEvents.off("activity", listen);
    }

    assert.partialDeepStrictEqual(
      heard.find((e) => e.kind === "runner.resting"),
      {
        payload: { cause: "access-denied", error, runner: "claude", until },
      },
    );
  });

  it("parks a run whose runner's login was refused, spending no attempt, until a sign-in finds it", async () => {
    found();
    const { driver, running, signedOut } = scripted();
    const drain = createScheduler(driver, asleep, unaskedIntegrations);
    const task = queue("priya");
    drain.tick();
    const error = "Failed to authenticate. API Error: 401 OAuth token has been revoked";
    signedOut.add("claude");
    running.get("priya")?.({ ...done(), outcome: { error, kind: "signedOut" } });
    await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));
    drain.tick();
    assert.partialDeepStrictEqual(store.getTask(task.id), {
      attempts: 0,
      state: { kind: "queued", lastError: error },
    });

    signedOut.delete("claude");
    drain.tick();
    assert.equal(kindOf(task), "running");
  });

  it("requeues runs cut short by a quit, no attempt spent, and starts nothing after them", async () => {
    found();
    const { driver, started } = scripted();
    const drain = createScheduler(driver, asleep, unaskedIntegrations);
    const cut = [queue("priya"), queue("mae")];
    const waiting = queue("sam");
    drain.tick();
    assert.equal(started(), 2);

    await drain.shutdown();

    assert.equal(store.getEmployee("mae")?.status, "idle");

    for (const task of cut) {
      assert.partialDeepStrictEqual(store.getTask(task.id), {
        attempts: 0,
        state: { kind: "queued", lastError: "Interrupted by app quit" },
      });
    }

    assert.equal(store.getEmployee("priya")?.status, "idle");
    assert.equal(kindOf(waiting), "queued");
    assert.equal(started(), 2);
  });

  it("waits for an aborted run to settle before it resolves", async () => {
    found();

    const slow: EmployeeRunner = {
      ...scripted().driver,
      runTask: async (_emp, _company, _task, _onEvent, _tools, signal) => {
        await once(signal, "abort");
        await delay(50);

        return interrupted;
      },
    };

    const drain = createScheduler(slow, asleep, unaskedIntegrations);
    const task = queue("priya");
    drain.tick();

    await drain.shutdown();

    assert.equal(store.getEmployee("priya")?.status, "idle");
    assert.equal(kindOf(task), "queued");
  });

  it("stops waiting on a run that never settles once the grace is up", async () => {
    found();

    const stuck: EmployeeRunner = {
      ...scripted().driver,
      runTask: () => Promise.withResolvers<RunResult>().promise,
    };

    const drain = createScheduler(stuck, asleep, unaskedIntegrations);
    const task = queue("priya");
    drain.tick();

    await drain.shutdown(10);

    assert.equal(kindOf(task), "running");
  });

  it("remembers the sessions the run left", async () => {
    await runOne({ ...done(), sessions: [SESSION] });
    assert.deepEqual(store.getEmployee("priya")?.sessions, [SESSION]);
  });

  it("keeps the sessions when the runner throws", async () => {
    found();
    store.noteRunEnd("priya", [SESSION]);

    const broken: EmployeeRunner = {
      ...scripted().driver,
      runTask: () => Promise.reject(new Error("no CLI")),
    };

    queue("priya");
    createScheduler(broken, asleep, unaskedIntegrations).tick();
    await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));
    assert.deepEqual(store.getEmployee("priya")?.sessions, [SESSION]);
  });

  it("takes an unused sign-off away with the task", async () => {
    found();
    const { driver, running } = scripted();
    const task = queue("priya");
    store.grantApproval(task.id, "git push");
    createScheduler(driver, asleep, unaskedIntegrations).tick();
    running.get("priya")?.(done());
    await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));
    assert.equal(store.consumeApproval(task.id, "git push"), false);
  });
});

const onProduct = (employeeId: string, productId: string) => {
  const task = store.createTask({
    assigneeId: employeeId,
    origin: "founder",
    productId,
    title: `Work for ${employeeId}`,
  });

  store.claimTask(task.id, employeeId);

  return task;
};

const twoProducts = () => {
  found();
  const home = store.listProducts()[0]?.id ?? "";
  const side = store.createProduct({ description: "a side project", name: "Side" }).id;
  const { driver, resting, running } = scripted();
  const drain = createScheduler(driver, asleep, unaskedIntegrations);

  return { drain, founder: founderActions(drain), home, resting, running, side };
};

const askToDeploy = async (
  { drain, running }: ReturnType<typeof twoProducts>,
  employeeId: string,
  productId: string,
) => {
  const task = onProduct(employeeId, productId);
  drain.tick();
  running.get(employeeId)?.({
    ...done(),
    outcome: {
      ask: { command: "npx vercel deploy --prod", rule: "deploy", type: "approval" },
      kind: "blocked",
    },
  });
  await waitFor(() => assert.equal(store.getEmployee(employeeId)?.status, "idle"));

  return task;
};

describe("a run the founder signed for", () => {
  it("waits for the run already in its workspace, and nobody new starts there meanwhile", async () => {
    const office = twoProducts();
    const { drain, founder, home, running, side } = office;
    onProduct("mae", home);
    drain.tick();
    const ask = await askToDeploy(office, "priya", home);

    const deploy = founder.resolveApproval(ask.id, true);
    const beside = onProduct("sam", home);
    drain.tick();

    assert.equal(kindOf(deploy), "queued");
    assert.equal(kindOf(beside), "queued");

    const elsewhere = onProduct("ana", side);
    drain.tick();

    assert.equal(kindOf(elsewhere), "running");

    running.get("mae")?.(done());
    await waitFor(() => assert.equal(kindOf(deploy), "running"));
  });

  it("has its workspace to itself while another product's work goes on", async () => {
    const office = twoProducts();
    const { drain, founder, home, running, side } = office;
    const ask = await askToDeploy(office, "priya", home);

    const deploy = founder.resolveApproval(ask.id, true);
    const beside = onProduct("sam", home);
    drain.tick();

    assert.equal(kindOf(deploy), "running");
    assert.equal(kindOf(beside), "queued");

    const elsewhere = onProduct("ana", side);
    drain.tick();

    assert.equal(kindOf(elsewhere), "running");

    running.get("priya")?.(done());
    await waitFor(() => assert.equal(kindOf(beside), "running"));
  });

  it("holds nobody back while its own runner rests", async () => {
    const office = twoProducts();
    const { drain, founder, home, resting } = office;
    const ask = await askToDeploy(office, "ana", home);
    resting.add("codex");

    const deploy = founder.resolveApproval(ask.id, true);
    const beside = onProduct("sam", home);
    drain.tick();

    assert.equal(kindOf(deploy), "queued");
    assert.equal(kindOf(beside), "running");
  });
});

const roomSaid = (text: string) => store.recentTeamMessages(50).some((m) => m.text === text);

describe("a standing sign-off", () => {
  it("approves a held call under its rule as the founder would, in its workspace alone", async () => {
    const office = twoProducts();
    const { drain, founder, home } = office;
    founder.setStandingSignOff("deploy", true);
    const ask = await askToDeploy(office, "priya", home);

    founder.answerStanding();
    const beside = onProduct("sam", home);
    drain.tick();

    const [continuation] = store.openTasksFor("priya");
    assert.equal(continuation?.state.kind, "running");
    assert.notEqual(kindOf(ask), "blocked");
    assert.equal(kindOf(beside), "queued");
    assert.equal(
      roomSaid("✅ Approved under the founder's standing sign-off: npx vercel deploy --prod"),
      true,
    );
  });

  it("leaves a call under another rule for the founder", async () => {
    const office = twoProducts();
    const { founder, home } = office;
    founder.setStandingSignOff("payments", true);
    const ask = await askToDeploy(office, "priya", home);

    founder.answerStanding();

    assert.equal(kindOf(ask), "blocked");
  });

  it("answers what already waits once the founder turns it on, and says so in the room", async () => {
    const office = twoProducts();
    const { founder, home } = office;
    const ask = await askToDeploy(office, "priya", home);

    assert.equal(kindOf(ask), "blocked");

    const company = founder.setStandingSignOff("deploy", true);

    assert.deepEqual(company.standingSignOffs, ["deploy"]);
    assert.notEqual(kindOf(ask), "blocked");
    assert.equal(
      roomSaid(
        "✅ The founder now signs off on deploys in advance: each one held for them is approved as it is asked.",
      ),
      true,
    );

    assert.deepEqual(founder.setStandingSignOff("deploy", false).standingSignOffs, []);
    assert.equal(
      roomSaid("✋ The founder signs off on deploys by hand again: each one waits for them."),
      true,
    );
  });
});

const openBet = (budgetUsd: number) => {
  const [product] = store.listProducts();

  return store.openBet({
    budgetUsd,
    hypothesis: "a post brings visitors",
    landingPath: null,
    metric: "users",
    productId: product?.id ?? "",
    target: 50,
    title: "Launch post",
    windowHours: 24,
  });
};

const blockOnLead = (origin: RunOrigin) => {
  const task = store.createTask({ assigneeId: "priya", origin, title: "Ask first" });
  store.claimTask(task.id, "priya");
  store.lockTaskForRun(task.id, "run-1");
  store.settleTask(task.id, "run-1", {
    ask: { question: "Which way?", type: "question" },
    kind: "blocked",
    summary: null,
  });
};

const routinesFiled = () => store.listOpenTasks().filter((t) => t.origin === "routine");

const proposing = () =>
  store.openTasksFor("priya").filter((t) => t.origin === "propose" && t.state.kind === "running");

const MINUTE = 60_000;

const proposeNothing = async () => {
  found();
  const { driver, running } = scripted();
  const drain = createScheduler(driver, asleep, unaskedIntegrations);
  drain.start();
  drain.stop();
  assert.equal(proposing().length, 1);
  running.get("priya")?.(done(1));
  await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));
  mock.timers.setTime(Date.now() + MINUTE);

  return () => {
    drain.start();
    drain.stop();
  };
};

const settling = () =>
  store.openTasksFor("priya").filter((t) => t.origin === "settle" && t.state.kind === "running");

const settleRun = () => {
  found();
  const bet = openBet(1);
  store.recordBetSpend(bet.id, 1);
  store.setBetReading(bet.id, 12, Date.now());
  const { driver, running } = scripted();
  const drain = createScheduler(driver, asleep, unaskedIntegrations);
  drain.start();
  drain.stop();
  assert.equal(settling().length, 1);
  assert.partialDeepStrictEqual(settling(), [{ betId: bet.id }]);

  return { bet, drain, running };
};

describe("asking the lead for the next bet", () => {
  for (const origin of ["routine", "founder", "delegated"] satisfies RunOrigin[]) {
    it(`goes on while the lead's ${origin} ask waits on the founder`, () => {
      found();
      blockOnLead(origin);
      const drain = createScheduler(scripted().driver, asleep, unaskedIntegrations);

      drain.start();
      drain.stop();

      assert.equal(proposing().length, 1);
    });
  }

  it("hands the proposal tools that fund nothing but the bet it opens", async () => {
    found();
    const { driver, tools } = scripted();
    const drain = createScheduler(driver, asleep, unaskedIntegrations);

    drain.start();
    drain.stop();

    assert.equal(proposing().length, 1);
    const handoff = { description: "write it", role: "engineer", title: "Draft the post" };
    const refused = await tools.get("priya")?.call("delegate", handoff);
    assert.equal(refused?.kind, "refused");
    assert.ok(refused?.text.includes("open_bet first"));
  });

  it("waits while the lead's last proposal does", () => {
    found();
    blockOnLead("propose");
    const drain = createScheduler(scripted().driver, asleep, unaskedIntegrations);

    drain.start();
    drain.stop();

    assert.deepEqual(proposing(), []);
  });

  for (const [what, news] of [
    ["a product starts", () => store.createProduct({ description: "a side one", name: "Side" })],
    ["a bet opens", () => store.measureBet(openBet(5).id, Date.now())],
  ] satisfies [string, () => void][]) {
    it(`files no second proposal after one that opened nothing, until ${what}`, async () => {
      mock.timers.enable({ apis: ["Date"], now: Date.now() });

      try {
        const tick = await proposeNothing();

        tick();
        assert.deepEqual(proposing(), []);

        news();
        tick();
        assert.equal(proposing().length, 1);
      } finally {
        mock.timers.reset();
      }
    });
  }

  it("has the lead write down what each closed bet taught, one closed while the founder was asked too", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.now() });

    try {
      found();
      const { driver, running, told } = scripted();
      const drain = createScheduler(driver, asleep, unaskedIntegrations);

      const end = async (result: RunResult) => {
        running.get("priya")?.(result);
        await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));
        mock.timers.setTime(Date.now() + 16 * MINUTE);
      };

      const lessons = () => {
        const text = told.get("priya") ?? "";
        const [asked] = /BEFORE YOU OPEN THE NEXT BET.*?lessons\.md/su.exec(text) ?? [""];

        return store
          .listBets()
          .filter((bet) => asked.includes(`(${bet.id}) on`))
          .map((bet) => bet.id);
      };

      const first = store.killBet(openBet(5).id, "nobody came", Date.now());
      mock.timers.setTime(Date.now() + MINUTE);
      drain.start();
      drain.stop();
      assert.deepEqual(lessons(), [first.id]);
      const [asked] = proposing();
      await end({
        ...done(),
        outcome: { ask: { question: "Which way?", type: "question" }, kind: "blocked" },
      });

      const second = store.killBet(openBet(5).id, "nobody came", Date.now());
      mock.timers.setTime(Date.now() + MINUTE);
      store.resolveBlockedWithAnswer(asked?.id ?? "", "the first one");
      drain.start();
      drain.stop();
      assert.deepEqual(lessons(), [first.id, second.id]);
      await end(done());

      drain.start();
      drain.stop();
      assert.equal(proposing().length, 1);
      assert.deepEqual(lessons(), []);
    } finally {
      mock.timers.reset();
    }
  });

  it("files no second proposal after a restart either, and reads no history to know", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.now() });

    try {
      const tick = await proposeNothing();
      const unreadable = path.join(shippedDir(), "unreadable", "TASK.md");
      mkdirSync(path.dirname(unreadable), { recursive: true });
      writeFileSync(unreadable, "garbage");
      store.initStore();

      tick();

      assert.deepEqual(proposing(), []);
      assert.ok(
        !store
          .loadReport()
          .skipped.map((s) => s.path)
          .includes(unreadable),
      );
    } finally {
      mock.timers.reset();
    }
  });

  it("asks again once a proposal that opened nothing is a quarter hour old", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.now() });

    try {
      const tick = await proposeNothing();

      mock.timers.setTime(Date.now() + 13 * MINUTE);
      tick();
      assert.deepEqual(proposing(), []);

      mock.timers.setTime(Date.now() + MINUTE);
      tick();
      assert.equal(proposing().length, 1);
    } finally {
      mock.timers.reset();
    }
  });
});

describe("a settle run", () => {
  it("that ends done with no call closes its bet unmeasured and files no second", async () => {
    const { bet, drain, running } = settleRun();

    running.get("priya")?.(done(1));
    await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));

    assert.partialDeepStrictEqual(store.getBet(bet.id), {
      spentUsd: 2,
      state: { kind: "killed", moved: null },
    });
    assert.ok(store.recentTeamMessages().at(-1)?.text.includes("neither measured nor killed it"));

    drain.start();
    drain.stop();

    assert.deepEqual(settling(), []);
    assert.equal(store.listShippedTasks().filter((t) => t.origin === "settle").length, 1);
  });

  it("leaves the bet it measured to its window", async () => {
    const { bet, running } = settleRun();

    store.measureBet(bet.id, Date.now());
    running.get("priya")?.(done(1));
    await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));

    assert.equal(store.getBet(bet.id)?.state.kind, "measuring");
  });
});

describe("a file the save refuses on every tick", () => {
  it("judges the other bets and still starts queued work past a verdict that cannot write", (t) => {
    found();
    const stuck = openBet(5);
    const other = openBet(5);

    for (const bet of [stuck, other]) {
      store.setBetReading(bet.id, 60, Date.now());
    }

    const task = queue("priya");
    const drain = createScheduler(scripted().driver, asleep, unaskedIntegrations);
    const undo = refuseWritesTo(betFile(stuck.id));
    const logged = t.mock.method(console, "error");

    try {
      assert.doesNotThrow(() => drain.start());
      assert.ok(faultReported(logged, `judge bet ${stuck.id}`));
    } finally {
      drain.stop();
      undo();
      logged.mock.restore();
    }

    assert.equal(store.getBet(stuck.id)?.state.kind, "open");
    assert.equal(store.getBet(other.id)?.state.kind, "won");
    assert.equal(kindOf(task), "running");
  });

  it("still sends idle hands to work past a due routine that cannot be marked run", (t) => {
    found(UNCAPPED, "game-studio");
    const [routine] = store.listRoutines();
    const drain = createScheduler(scripted().driver, asleep, unaskedIntegrations);
    const undo = refuseWritesTo(routineFile(routine?.id ?? ""));
    mock.timers.enable({ apis: ["Date"], now: Date.now() + 25 * 3_600_000 });
    const logged = t.mock.method(console, "error");

    try {
      assert.doesNotThrow(() => drain.start());
      assert.ok(faultReported(logged, `mark routine ${routine?.id}`));
    } finally {
      drain.stop();
      undo();
      logged.mock.restore();
      mock.timers.reset();
    }

    assert.equal(proposing().length, 1);
    assert.deepEqual(routinesFiled(), []);
  });
});

describe("a due routine", () => {
  it("goes only to someone whose runner can start it, and waits till one can", () => {
    found(UNCAPPED, "game-studio");
    const { driver, signedOut } = scripted();
    const drain = createScheduler(driver, asleep, unaskedIntegrations);
    mock.timers.enable({ apis: ["Date"], now: Date.now() + 25 * 3_600_000 });

    try {
      signedOut.add("claude").add("codex");
      drain.start();
      drain.stop();
      assert.deepEqual(routinesFiled(), []);
      assert.equal(store.listRoutines()[0]?.lastRunAt, null);

      signedOut.delete("codex");
      drain.start();
      drain.stop();
      assert.equal(routinesFiled().length, 1);
      assert.partialDeepStrictEqual(routinesFiled(), [{ assigneeId: "ana" }]);
    } finally {
      mock.timers.reset();
    }
  });
});

describe("a bet that stops taking work mid-run", () => {
  it("drops the task of a run that parks, rather than queue it again, and counts no failure", async () => {
    found();
    const bet = openBet(5);
    const { driver, running } = scripted();

    const task = store.createTask({
      assigneeId: "priya",
      betId: bet.id,
      origin: "work",
      title: "Post it",
    });

    store.claimTask(task.id, "priya");
    createScheduler(driver, asleep, unaskedIntegrations).tick();
    store.measureBet(bet.id, Date.now());
    const heard: ActivityEvent[] = [];
    const listen = (e: ActivityEvent) => heard.push(e);
    activityEvents.on("activity", listen);

    try {
      running.get("priya")?.({
        ...done(),
        outcome: {
          cause: "usage-limit",
          error: "usage limit",
          kind: "resting",
          until: Date.now() + 60_000,
        },
      });
      await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));
    } finally {
      activityEvents.off("activity", listen);
    }

    assert.equal(store.getTask(task.id), null);
    assert.equal(store.listShippedTasks().length, 1);
    assert.partialDeepStrictEqual(store.listShippedTasks(), [
      { id: task.id, state: { kind: "dropped", reason: "bet is measuring" } },
    ]);
    assert.deepEqual(
      heard.filter((e) => e.kind === "task.dead"),
      [],
    );
    assert.partialDeepStrictEqual(
      heard.find((e) => e.kind === "status"),
      { message: "dropped" },
    );
  });

  it("drops the task of a run that asks the founder once its bet has closed", async () => {
    found();
    const bet = openBet(5);
    const { driver, running } = scripted();

    const task = store.createTask({
      assigneeId: "priya",
      betId: bet.id,
      origin: "work",
      title: "Post it",
    });

    store.claimTask(task.id, "priya");
    createScheduler(driver, asleep, unaskedIntegrations).tick();
    store.killBet(bet.id, "dud", Date.now());
    const heard: ActivityEvent[] = [];
    const listen = (e: ActivityEvent) => heard.push(e);
    activityEvents.on("activity", listen);

    try {
      running.get("priya")?.({
        ...done(),
        outcome: { ask: { question: "Ship it?", type: "question" }, kind: "blocked" },
      });
      await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));
    } finally {
      activityEvents.off("activity", listen);
    }

    assert.equal(store.getTask(task.id), null);
    assert.equal(store.listShippedTasks().length, 1);
    assert.partialDeepStrictEqual(store.listShippedTasks(), [
      { id: task.id, state: { kind: "dropped", reason: "bet closed" } },
    ]);
    assert.partialDeepStrictEqual(
      heard.find((e) => e.kind === "status"),
      { message: "dropped" },
    );
    assert.partialDeepStrictEqual(
      heard.find((e) => e.kind === "run.end"),
      {
        payload: { outcome: { kind: "blocked" }, settled: "dropped" },
      },
    );
  });

  it("names none of the work a killed bet dropped among the failures in the lead's next brief", () => {
    found();
    const bet = openBet(5);
    store.createTask({ assigneeId: "mae", betId: bet.id, origin: "work", title: "Post it" });
    store.killBet(bet.id, "dud", Date.now());
    const drain = createScheduler(scripted().driver, asleep, unaskedIntegrations);

    drain.start();
    drain.stop();

    assert.ok(proposing()[0]?.description?.includes("fixing or unblocking:\n(none)"));
  });
});

describe("a release", () => {
  it("frees a spent-out bet for the lead to settle once the leaver's queued work goes", () => {
    found();
    const bet = openBet(1);
    store.recordBetSpend(bet.id, 1);

    const task = store.createTask({
      assigneeId: "mae",
      betId: bet.id,
      origin: "work",
      title: "Post it",
    });

    store.claimTask(task.id, "mae");
    store.archiveEmployee("mae");
    const drain = createScheduler(scripted().driver, asleep, unaskedIntegrations);

    drain.start();
    drain.stop();

    assert.equal(store.openTasksFor("priya").length, 1);
    assert.partialDeepStrictEqual(store.openTasksFor("priya"), [
      { betId: bet.id, origin: "settle", state: { kind: "running" } },
    ]);
    assert.equal(store.listShippedTasks().length, 1);
    assert.partialDeepStrictEqual(store.listShippedTasks(), [
      { id: task.id, state: { kind: "dropped", reason: "Mae was released" } },
    ]);
  });

  it("carries the founder's answer to a leaver's funded ask to the lead", async () => {
    found();
    const bet = openBet(5);
    const { driver, running } = scripted();
    const drain = createScheduler(driver, asleep, unaskedIntegrations);

    const task = store.createTask({
      assigneeId: "mae",
      betId: bet.id,
      origin: "work",
      title: "Post it",
    });

    drain.enqueue(task.id, "mae");
    running.get("mae")?.({
      ...done(),
      outcome: { ask: { question: "Ship it?", type: "question" }, kind: "blocked" },
    });
    await waitFor(() => assert.equal(store.getEmployee("mae")?.status, "idle"));
    store.archiveEmployee("mae");

    const continuation = founderActions(drain).answerQuestion(task.id, "yes");

    assert.equal(continuation.assigneeId, "priya");
    assert.equal(kindOf(continuation), "running");
  });

  it("carries a sign-off the founder gave the leaver, not yet run, to the lead", async () => {
    found();
    const bet = openBet(5);
    const { driver, resting, running } = scripted();
    const drain = createScheduler(driver, asleep, unaskedIntegrations);

    const task = store.createTask({
      assigneeId: "mae",
      betId: bet.id,
      origin: "work",
      title: "Post it",
    });

    drain.enqueue(task.id, "mae");
    running.get("mae")?.({
      ...done(),
      outcome: {
        ask: { command: "npx vercel deploy --prod", rule: "deploy", type: "approval" },
        kind: "blocked",
      },
    });
    await waitFor(() => assert.equal(store.getEmployee("mae")?.status, "idle"));
    resting.add("claude");
    const continuation = founderActions(drain).resolveApproval(task.id, true);

    assert.partialDeepStrictEqual(store.archiveEmployee("mae"), { dropped: 0, rehomed: 1 });
    assert.partialDeepStrictEqual(store.getTask(continuation.id), {
      assigneeId: "priya",
      state: { kind: "queued" },
    });
    assert.equal(store.holdsApproval(continuation.id), true);
  });
});

const POST: BlockedAsk = {
  action: "Post the launch thread",
  draft: "We built a thing.",
  instructions: "Post it on r/SideProject, then send me its URL.",
  type: "action",
};

const blockedOn = async (ask: BlockedAsk, productId?: string | null) => {
  found();
  const bet = openBet(5);
  const { driver, running } = scripted();
  const drain = createScheduler(driver, asleep, unaskedIntegrations);

  const task = store.createTask({
    assigneeId: "mae",
    betId: bet.id,
    origin: "work",
    productId: productId === undefined ? bet.productId : productId,
    title: "Launch",
  });

  drain.enqueue(task.id, "mae");
  running.get("mae")?.({ ...done(), outcome: { ask, kind: "blocked" } });
  await waitFor(() => assert.equal(store.getEmployee("mae")?.status, "idle"));
  drain.start();
  drain.stop();

  return { bet, drain, founder: founderActions(drain), running, task };
};

const bindFor = (productId: string | null): BlockedAsk => ({
  integration: "vercel",
  productId,
  reason: "to bind the product so its users bet can be measured",
  type: "integration",
});

describe("an integration the founder connects", () => {
  const KEY: BlockedAsk = {
    integration: "stripe",
    productId: null,
    reason: "to sell a plan through a payment link",
    type: "integration",
  };

  it("leaves a Stripe ask waiting while the key saved is in test mode", async () => {
    const { founder, task } = await blockedOn(KEY);
    writeFileSync(
      path.join(root, "vault.json"),
      JSON.stringify({ STRIPE_SECRET_KEY: "sk_test_x" }),
    );
    founder.resumeIntegrationAsks("stripe");
    assert.equal(kindOf(task), "blocked");
  });

  it("resumes a Stripe ask once a live key is saved, and no other integration's", async () => {
    const { founder, task } = await blockedOn(KEY);
    founder.resumeIntegrationAsks("printful");
    assert.equal(kindOf(task), "blocked");
    founder.resumeIntegrationAsks("stripe");
    assert.notEqual(kindOf(task), "blocked");
  });

  it("resumes a product's Vercel ask only once that product is bound", async () => {
    const { founder, task } = await blockedOn(bindFor("acme"));
    const home = task.productId ?? "";
    assert.equal(home, "acme");
    const side = store.createProduct({ description: "a side project", name: "Side" }).id;
    founder.resumeVercelAsks({ kind: "product", productId: side });
    assert.equal(kindOf(task), "blocked");
    founder.resumeVercelAsks({ kind: "product", productId: home });
    assert.notEqual(kindOf(task), "blocked");
  });

  it("resumes every product's Vercel ask once the first token is saved, whichever product it came through", async () => {
    const { founder, task } = await blockedOn({
      integration: "vercel",
      productId: "acme",
      reason: "to deploy Acme",
      type: "integration",
    });

    store.createProduct({ description: "a side project", name: "Side" });
    founder.resumeVercelAsks({ kind: "token" });
    assert.notEqual(kindOf(task), "blocked");
  });

  it("resumes a Vercel ask about another product once that product is bound, not the run's own", async () => {
    const { founder, task } = await blockedOn(bindFor("side"));
    const side = store.createProduct({ description: "a side project", name: "Side" }).id;
    assert.equal(side, "side");
    founder.resumeVercelAsks({ kind: "product", productId: task.productId ?? "" });
    assert.equal(kindOf(task), "blocked");
    founder.resumeVercelAsks({ kind: "product", productId: side });
    assert.notEqual(kindOf(task), "blocked");
  });

  it("resumes a Vercel ask that named no product on any binding", async () => {
    const { founder, task } = await blockedOn(bindFor(null), null);
    const side = store.createProduct({ description: "a side project", name: "Side" }).id;
    founder.resumeVercelAsks({ kind: "product", productId: side });
    assert.notEqual(kindOf(task), "blocked");
  });
});

const workOn = (betId: string) =>
  store.listOpenTasks().filter((t) => t.betId === betId && t.state.kind !== "blocked");

describe("an action only the founder can take", () => {
  it("gives its bet one run beside it, and once that asks for nothing none more, a restart included", async () => {
    const { bet, drain, running } = await blockedOn(POST);
    const [beside, ...others] = workOn(bet.id);
    assert.deepEqual(others, []);
    assert.match(beside?.description ?? "", /\n- Post the launch thread\n/u);

    running.get(beside?.assigneeId ?? "")?.(done());
    await waitFor(() => assert.deepEqual(workOn(bet.id), []));
    drain.start();
    drain.stop();
    assert.deepEqual(workOn(bet.id), []);

    store.initStore();
    drain.start();
    drain.stop();
    assert.deepEqual(workOn(bet.id), []);
  });

  it("still gives its bet a run when one briefed before the ask ends done after it", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    found();
    const bet = openBet(5);
    const { driver, running } = scripted();
    const drain = createScheduler(driver, asleep, unaskedIntegrations);
    const work = { betId: bet.id, origin: "work", productId: bet.productId } as const;

    for (const assigneeId of ["mae", "priya"]) {
      drain.enqueue(store.createTask({ ...work, assigneeId, title: "Launch" }).id, assigneeId);
    }

    t.mock.timers.tick(1);
    running.get("mae")?.({ ...done(), outcome: { ask: POST, kind: "blocked" } });
    await waitFor(() => assert.equal(store.getEmployee("mae")?.status, "idle"));
    running.get("priya")?.(done());
    await waitFor(() => assert.deepEqual(workOn(bet.id), []));

    drain.start();
    drain.stop();
    assert.equal(workOn(bet.id).length, 1);
  });

  it("gives its bet no hands while a question waits", async () => {
    const { bet } = await blockedOn({ question: "Monthly or yearly?", type: "question" });
    assert.deepEqual(workOn(bet.id), []);
  });

  it("resumes with what the founder sent back", async () => {
    const { bet, founder, task } = await blockedOn(POST);

    const continuation = founder.resolveAction(task.id, {
      kind: "done",
      note: "https://reddit.com/r/SideProject/1",
    });

    assert.partialDeepStrictEqual(continuation, { assigneeId: "mae", betId: bet.id });
    assert.ok(
      continuation.description?.includes(
        "> a step only a human could take: Post the launch thread\n",
      ),
    );
    assert.ok(
      continuation.description?.includes(
        "Done. They sent back: https://reddit.com/r/SideProject/1",
      ),
    );
    assert.equal(kindOf(continuation), "queued");
  });

  it("carries the founder's reason when they could not", async () => {
    const { founder, task } = await blockedOn(POST);

    const continuation = founder.resolveAction(task.id, {
      kind: "cant",
      reason: "no Reddit account",
    });

    assert.ok(continuation.description?.includes("They could not: no Reddit account."));
  });

  it("answers only an action", async () => {
    const { founder, task } = await blockedOn({ question: "Ship it?", type: "question" });

    assert.throws(() => founder.resolveAction(task.id, { kind: "done", note: "" }), RefusalError);
    assert.equal(kindOf(task), "blocked");
  });

  it("sends none of IdleBiz's own keys to the team, whatever the founder types", async () => {
    const { founder, task } = await blockedOn(POST);
    const key = "sk_live_founders_own_key";
    writeFileSync(path.join(root, "vault.json"), JSON.stringify({ STRIPE_SECRET_KEY: key }));

    const card = store.raiseOrderCard(
      { kind: "order", orderId: "1", trouble: "deliver it" },
      "Order 1: deliver it",
      {
        action: "Send Ada the memo",
        draft: null,
        instructions: "…",
        type: "action",
      },
    );

    for (const send of [
      () => founder.resolveAction(task.id, { kind: "done", note: `use ${key}` }),
      () => founder.resolveAction(card?.id ?? "", { kind: "done", note: key }),
      () => founder.resolveAction(card?.id ?? "", { kind: "done", note: "rk_live_some0therKey" }),
      () => founder.founderMessage(`@mae the key is ${key}`),
      () => founder.directEmployee("mae", key),
    ]) {
      assert.throws(send, RefusalError);
    }

    assert.equal(kindOf(task), "blocked");
    assert.equal(store.getTask(card?.id ?? "")?.state.kind, "blocked");
    assert.ok(!JSON.stringify(store.recentTeamMessages()).includes(key));
  });

  it("sends the team no Stripe secret key, and a restricted one they asked for", async () => {
    const { founder, task } = await blockedOn(POST);
    const secret = "sk_live_foundersUnrestricted1";

    for (const send of [
      () => founder.resolveAction(task.id, { kind: "done", note: `here: ${secret}` }),
      () => founder.resolveAction(task.id, { kind: "cant", reason: "sk_test_onlyTheTestOne1" }),
      () => founder.founderMessage(`@mae use ${secret}`),
      () => founder.directEmployee("mae", secret),
    ]) {
      assert.throws(
        send,
        /Nothing was sent: that holds a Stripe secret key \(sk_\), which can charge, refund and pay out on your whole account/u,
      );
    }

    assert.equal(kindOf(task), "blocked");
    assert.ok(!JSON.stringify(store.recentTeamMessages()).includes(secret));

    const continuation = founder.resolveAction(task.id, {
      kind: "done",
      note: "rk_live_checkoutReadOnly1",
    });

    assert.ok(continuation.description?.includes("rk_live_checkoutReadOnly1"));
  });

  it("settles an order card with no run, telling the room what the founder did", () => {
    found();
    const founder = founderActions(createScheduler(scripted().driver, asleep, unaskedIntegrations));

    const card = store.raiseOrderCard(
      { kind: "order", orderId: "1", trouble: "Printful marked it failed" },
      "Order 1: Printful marked it failed",
      { action: "Check Ada's order", draft: null, instructions: "…", type: "action" },
    );

    const settled = founder.resolveAction(card?.id ?? "", { kind: "cant", reason: "on holiday" });

    assert.partialDeepStrictEqual(settled, { assigneeId: null, state: { kind: "settled" } });
    assert.deepEqual(store.listOpenTasks(), []);
    assert.partialDeepStrictEqual(store.recentTeamMessages().at(-1), {
      from: { kind: "founder" },
      text: "📦 Order 1: Printful marked it failed: couldn't — on holiday",
    });
  });
});

describe("a tool call's title in the activity log", () => {
  const value = `sk-proj-${"Zq7".repeat(60)}`;
  const env = `{"name":"OPENAI_API_KEY","value":"${value}"}`;

  const setEnvTitles = [
    `idlebiz set-env '${env}'`,
    `idlebiz set_env - <<'EOF'\n${env}\nEOF`,
    `printf '%s' '${env}' | idlebiz set-env -`,
    `V='${env}'\nidlebiz set-env "$V"`,
  ];

  for (const title of setEnvTitles) {
    it(`keeps none of the value set_env was given: ${title}`, () => {
      assert.equal(loggedToolName(title), "set_env");
    });
  }

  for (const { logged, title, what } of [
    {
      logged: "cat > .env <<'EOF'",
      title: `cat > .env <<'EOF'\nAPI_TOKEN=hunter2\nEOF`,
      what: "its heredoc body left out",
    },
    { logged: `${"x".repeat(160)}…`, title: "x".repeat(200), what: "capped at 160 chars" },
    {
      logged: `idlebiz message-team '{"text":"shipped"}'`,
      title: `idlebiz message-team '{"text":"shipped"}'`,
      what: "a short one whole",
    },
  ]) {
    it(`keeps any other title as one short line (${what})`, () => {
      assert.equal(loggedToolName(title), logged);
    });
  }

  it("writes none of a set_env value to activity.jsonl", async () => {
    found();

    const announcing: EmployeeRunner = {
      ...scripted().driver,
      runTask: (_emp, _company, _task, onEvent) => {
        for (const title of setEnvTitles) {
          onEvent({ kind: "execute", title, type: "tool_start" });
        }

        return Promise.resolve(done());
      },
    };

    queue("priya");
    createScheduler(announcing, asleep, unaskedIntegrations).tick();
    await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));

    const log = readFileSync(activityFile(), "utf-8");
    assert.equal(log.match(/"message":"set_env"/gu)?.length, setEnvTitles.length);
    assert.ok(!log.includes("Zq7"));
  });
});

const reacting = () => store.listOpenTasks().filter((t) => t.origin === "event");

const sale = (id: string) =>
  noteCompanyEvent({
    at: Date.now(),
    id,
    kind: "sale",
    productId: null,
    text: `💵 Sold the guide (${id})`,
  });

describe("waking the lead for what happened", () => {
  it("files the lead one run for every event waiting, ahead of the next bet", () => {
    found();
    sale("a");
    sale("b");
    const drain = createScheduler(scripted().driver, asleep, unaskedIntegrations);

    drain.start();
    drain.stop();

    const [wake] = reacting();
    assert.equal(reacting().length, 1);
    assert.equal(wake?.assigneeId, "priya");
    assert.match(wake?.description ?? "", /Sold the guide \(a\)[\s\S]*Sold the guide \(b\)/u);
    assert.equal(proposing().length, 0);
  });

  it("wakes nobody for an event heard of before, nor while autopilot is off", () => {
    found();
    sale("a");
    setAutopilot(false);
    const drain = createScheduler(scripted().driver, asleep, unaskedIntegrations);

    drain.start();
    drain.stop();
    assert.equal(reacting().length, 0);

    setAutopilot(true);
    drain.start();
    drain.stop();
    sale("a");
    drain.start();
    drain.stop();
    assert.equal(reacting().length, 1);
  });

  it("tells the lead of an event whose run could not be filed, once the cooldown is out", (t) => {
    found();
    sale("a");
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const logged = t.mock.method(console, "error", () => {});
    const drain = createScheduler(scripted().driver, asleep, unaskedIntegrations);
    const aside = `${tasksDir()}.aside`;
    renameSync(tasksDir(), aside);
    const undo = refuseWritesUnder(tasksDir());

    drain.start();
    drain.stop();
    undo();
    renameSync(aside, tasksDir());

    assert.equal(reacting().length, 0);
    assert.equal(waitingEvents(), 1);
    assert.equal(faultReported(logged, "autopilot"), true);

    t.mock.timers.setTime(Date.now() + EVENT_WAKE_COOLDOWN_MS);
    drain.start();
    drain.stop();

    assert.equal(waitingEvents(), 0);
    assert.match(reacting()[0]?.description ?? "", /Sold the guide \(a\)/u);
  });
});
