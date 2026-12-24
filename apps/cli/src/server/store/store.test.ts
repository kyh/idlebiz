import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import type { ActivityEvent } from "@repo/domain/activity";
import { UNNAMED_PRODUCT_DESCRIPTION } from "@repo/domain/domain";
import { activityEvents, publishActivity } from "../company/activity.ts";
import { RefusalError } from "../refusal.ts";
import { parseDoc, serializeDoc } from "./frontmatter.ts";
import { taskToDoc } from "./task-codec.ts";
import * as store from "./store.ts";
import { createScheduler } from "../scheduler.ts";
import { runnerPool } from "../agents/runner-pool.ts";
import {
  approvalsFile,
  companyDir,
  companyFile,
  productsDir,
  sharedDir,
  shippedDir,
  sinceLastLookFile,
  taskFile,
  tasksDir,
  employeeAgentDir,
  productWorkspace,
} from "../paths.ts";
import { unaskedIntegrations } from "../test-support/integrations.ts";
import { refuseWritesTo } from "../test-support/refused-writes.ts";
import { foundAcme, freshSave, hire } from "../test-support/save.ts";
import { block, firstProduct, launch, recruit, stateOf, writeDead } from "../test-support/store.ts";
import { faultReported } from "../test-support/reports.ts";

const root = freshSave();
const asleep = { hold: () => {} };
const scheduler = createScheduler(runnerPool, asleep, unaskedIntegrations);

const restamp = (format: number) => {
  writeFileSync(
    companyFile(),
    readFileSync(companyFile(), "utf-8").replace(/format: \d+/u, `format: ${format}`),
  );
};

const finish = (taskId: string, employeeId: string, summary: string) => {
  store.claimTask(taskId, employeeId);
  store.lockTaskForRun(taskId, "run-1");
  store.settleTask(taskId, "run-1", { kind: "done", summary });
};

const saveSnapshot = (dir: string) =>
  new Map<string, string>(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = path.join(entry.parentPath, entry.name);

        return [path.relative(dir, file), readFileSync(file, "utf-8")];
      }),
  );

describe("the shipping log", () => {
  it("moves a task that settles done out of the open queue into shipped/", () => {
    foundAcme();
    const emp = store.createEmployee(recruit("Priya"));
    const task = store.createTask({ origin: "founder", title: "Ship it" });
    finish(task.id, emp.id, "shipped");

    assert.equal(existsSync(path.join(tasksDir(), task.id)), false);
    assert.equal(existsSync(path.join(shippedDir(), task.id, "TASK.md")), true);
    assert.deepEqual(store.listOpenTasks(), []);
    assert.equal(store.getTask(task.id), null);
    assert.deepEqual(
      store.listShippedTasks().map((t) => t.id),
      [task.id],
    );
  });

  it("reads the shipping log from disk only when asked, and boot shelves done work left in the queue", () => {
    foundAcme();
    const emp = store.createEmployee(recruit("Sana"));
    const shipped = store.createTask({ origin: "founder", title: "Done before" });
    finish(shipped.id, emp.id, "one");
    const open = store.createTask({ origin: "founder", title: "Still open" });

    const stranded = store.createTask({ origin: "founder", title: "Stranded done" });
    store.claimTask(stranded.id, emp.id);
    store.lockTaskForRun(stranded.id, "run-2");
    store.settleTask(stranded.id, "run-2", { kind: "done", summary: "two" });
    const strandedPkg = path.join(shippedDir(), stranded.id);
    renameSync(strandedPkg, path.join(tasksDir(), stranded.id));

    store.initStore();
    assert.equal(existsSync(path.join(tasksDir(), stranded.id)), false);
    assert.equal(existsSync(strandedPkg), true);
    assert.deepEqual(
      store.listOpenTasks().map((t) => t.id),
      [open.id],
    );
    assert.deepEqual(
      store
        .listShippedTasks()
        .map((t) => t.id)
        .toSorted(),
      [stranded.id, shipped.id].toSorted(),
    );
  });

  it("never hands a new task a slug the shipping log already holds", () => {
    foundAcme();
    const emp = store.createEmployee(recruit("Wren"));

    for (const slug of ["same-title", "same-title-2"]) {
      const task = store.createTask({ origin: "founder", title: "Same title" });
      assert.equal(task.id, slug);
      finish(task.id, emp.id, "done");
    }

    assert.equal(store.createTask({ origin: "founder", title: "Same title" }).id, "same-title-3");
  });
});

describe("products", () => {
  it("founds a company with its first product's code in its package and a shared/ beside it", () => {
    const co = foundAcme();
    const [first, ...rest] = store.listProducts();
    assert.deepEqual(rest, []);
    assert.equal(first?.name, co.name);
    assert.equal(first?.workspaceDir, productWorkspace(first?.id ?? ""));
    assert.equal(co.workspaceDir, sharedDir());
    assert.equal(existsSync(first?.workspaceDir ?? ""), true);
    assert.equal(existsSync(co.workspaceDir), true);
    assert.equal(existsSync(path.join(productsDir(), first?.id ?? "", "PRODUCT.md")), true);
  });

  it("founds a company with no pitch, its first product left for the team to name", () => {
    foundAcme([], { mission: null });
    store.initStore();
    assert.equal(store.getCompany()?.mission, null);
    assert.equal(store.listProducts()[0]?.description, UNNAMED_PRODUCT_DESCRIPTION);
  });

  it("names a product the lead picked, keeping its slug, on disk and in every agent's instructions", () => {
    foundAcme();
    const emp = store.createEmployee(recruit("Quinn"));
    const [first] = store.listProducts();
    const id = first?.id ?? "";

    const named = store.nameProduct(id, {
      description: " Invoices that chase themselves. ",
      name: " Ledgerly ",
    });

    assert.partialDeepStrictEqual(named, {
      description: "Invoices that chase themselves.",
      id,
      name: "Ledgerly",
    });
    store.initStore();
    assert.partialDeepStrictEqual(store.getProduct(id), {
      description: "Invoices that chase themselves.",
      name: "Ledgerly",
    });
    assert.ok(
      store
        .employeeInstructions(emp.id)
        .includes(`**Ledgerly** (\`${id}\`) — Invoices that chase themselves.`),
    );
  });

  for (const [what, draft] of [
    ["an empty name", { description: "x", name: "  " }],
    ["a name past 80 characters", { description: "x", name: "n".repeat(81) }],
    ["an empty description", { description: "", name: "Ledgerly" }],
    ["a description past 600 characters", { description: "d".repeat(601), name: "Ledgerly" }],
    ["the unnamed placeholder", { description: UNNAMED_PRODUCT_DESCRIPTION, name: "Ledgerly" }],
  ] as const) {
    it(`refuses to name a product with ${what}`, () => {
      foundAcme();
      const [first] = store.listProducts();
      assert.throws(() => store.nameProduct(first?.id ?? "", draft), RefusalError);
      assert.equal(store.listProducts()[0]?.name, first?.name);
    });
  }

  it("refuses to name a product it does not have, or one it retired", () => {
    foundAcme();
    const gadget = store.createProduct({ description: "x", name: "Gadget" });
    store.killProduct(gadget.id, "dud", null);
    const draft = { description: "x", name: "Ledgerly" };
    assert.throws(() => store.nameProduct("nope", draft), /No product "nope" here/u);
    assert.throws(
      () => store.nameProduct(gadget.id, draft),
      ({ message }: Error) => message.includes(`${gadget.id} is retired`),
    );
  });

  it("gives a save without a shared folder one at boot", () => {
    const co = foundAcme();
    rmSync(co.workspaceDir, { recursive: true });
    store.initStore();
    assert.equal(store.getCompany()?.workspaceDir, sharedDir());
    assert.equal(existsSync(co.workspaceDir), true);
  });

  it("gives a later product its own workspace and tells every agent about it", () => {
    foundAcme();
    const emp = store.createEmployee(recruit("Quinn"));

    const gadget = store.createProduct({
      description: "A second thing.",
      name: "Gadget",
    });

    assert.equal(gadget.workspaceDir, productWorkspace(gadget.id));
    assert.equal(existsSync(gadget.workspaceDir), true);
    assert.ok(store.employeeInstructions(emp.id).includes(gadget.workspaceDir));
    assert.equal(store.attentionProduct()?.id, store.listProducts()[0]?.id);
  });

  it("attributes a ship to the product the task named, and turns autopilot to the other", () => {
    foundAcme();
    const emp = store.createEmployee(recruit("Ravi"));
    const [first] = store.listProducts();
    const gadget = store.createProduct({ description: "x", name: "Gadget" });
    const task = store.createTask({ origin: "founder", productId: gadget.id, title: "Ship it" });
    finish(task.id, emp.id, "done");
    store.recordShip(task.productId, "shipped");
    assert.equal(store.getProduct(gadget.id)?.ships, 1);
    assert.equal(store.getProduct(first?.id ?? "")?.ships, 0);
    assert.equal(store.getCompany()?.ships, 1);
    assert.equal(store.attentionProduct()?.id, first?.id);
    assert.equal(store.listShippedTasks()[0]?.productId, gadget.id);
  });

  it("refuses to bind a product to a Vercel project another product holds", () => {
    foundAcme();
    const [first] = store.listProducts();
    const gadget = store.createProduct({ description: "x", name: "Gadget" });
    const binding = { projectId: "prj_1", projectName: "site", teamId: null };
    store.setProductVercel(first?.id ?? "", binding);
    assert.throws(() => store.setProductVercel(gadget.id, binding), RefusalError);
    assert.equal(store.getProduct(gadget.id)?.vercel, null);
    assert.deepEqual(store.setProductVercel(first?.id ?? "", binding).vercel, binding);
  });
});

describe("a write that fails", () => {
  it("leaves the task as the save has it, free to lock again", () => {
    foundAcme();
    const employee = store.createEmployee(recruit("Priya"));
    const task = store.createTask({ origin: "founder", title: "Ship it" });
    store.claimTask(task.id, employee.id);
    const undo = refuseWritesTo(taskFile(task.id));

    try {
      assert.throws(() => store.lockTaskForRun(task.id, "run-1"));
    } finally {
      undo();
    }

    assert.equal(store.getTask(task.id)?.state.kind, "queued");
    assert.partialDeepStrictEqual(store.lockTaskForRun(task.id, "run-2")?.state, {
      kind: "running",
      runId: "run-2",
    });
  });

  it("still hands a failed run's task back to the queue", () => {
    foundAcme();
    const employee = store.createEmployee(recruit("Priya"));
    const task = store.createTask({ origin: "founder", title: "Ship it" });
    store.claimTask(task.id, employee.id);
    store.lockTaskForRun(task.id, "run-1");
    const undo = refuseWritesTo(taskFile(task.id));

    try {
      assert.throws(() => store.failTask(task.id, "run-1", "boom"));
    } finally {
      undo();
    }

    assert.partialDeepStrictEqual(store.getTask(task.id), {
      attempts: 1,
      state: { kind: "queued", lastError: "boom" },
    });
  });
});

describe("founding publication", () => {
  it("publishes the complete roster, products, and routines using final workspace paths", () => {
    foundAcme([{ ...hire("Mae"), role: "lead", title: "Team lead" }, hire("Priya")], {
      budget: { capUsd: 0, mode: "capped" },
      businessType: "game-studio",
    });
    const files = saveSnapshot(companyDir());

    assert.equal(files.has("COMPANY.md"), true);
    assert.equal(files.has("products/acme/PRODUCT.md"), true);
    assert.equal(files.has("agents/priya/AGENTS.md"), true);
    assert.equal(files.has("agents/mae/AGENTS.md"), true);
    assert.equal(files.has("routines/business-review/ROUTINE.md"), false);
    assert.equal(files.has("routines/playtest-session/ROUTINE.md"), true);
    assert.ok(files.get("agents/mae/AGENTS.md")?.includes("**hire**"));

    for (const body of files.values()) {
      assert.ok(!body.includes(".founding-"));
    }

    assert.equal(existsSync(productWorkspace("acme")), true);
    assert.ok(files.get("agents/priya/AGENTS.md")?.includes(productWorkspace("acme")));
    assert.deepEqual(
      readdirSync(root).filter((entry) => entry.startsWith(".founding-")),
      [],
    );

    assert.deepEqual(store.initStore(), { skipped: [] });
    assert.equal(store.getCompany()?.leaderId, "mae");
    assert.deepEqual(
      store
        .listEmployees()
        .map((employee) => employee.id)
        .toSorted(),
      ["mae", "priya"],
    );
    assert.deepEqual(
      store.listRoutines().map((r) => r.id),
      ["playtest-session"],
    );
  });

  for (const hasCompanyFile of [false, true]) {
    it(`ignores an interrupted stage with COMPANY.md present: ${String(hasCompanyFile)}`, () => {
      const staging = path.join(root, ".founding-interrupted");
      mkdirSync(path.join(staging, "agents", "priya"), { recursive: true });
      writeFileSync(path.join(staging, "agents", "priya", "AGENTS.md"), "partial employee");

      if (hasCompanyFile) {
        writeFileSync(
          path.join(staging, "COMPANY.md"),
          serializeDoc({
            body: "",
            fields: { name: "Acme", slug: "acme" },
            metadata: { createdAt: 1 },
          }),
        );
      }

      const before = saveSnapshot(staging);

      assert.deepEqual(store.initStore(), { skipped: [] });
      assert.equal(store.getCompany(), null);
      assert.equal(existsSync(companyDir()), false);

      foundAcme([], { budget: { capUsd: 0, mode: "capped" } });

      assert.equal(store.getCompany()?.id, "acme");
      assert.equal(existsSync(companyFile()), true);
      assert.deepEqual(saveSnapshot(staging), before);
      assert.deepEqual(
        readdirSync(root).filter((entry) => entry.startsWith(".founding-")),
        [".founding-interrupted"],
      );
    });
  }
});

describe("the one company a root holds", () => {
  it("refuses to act with no company loaded", () => {
    assert.equal(store.getCompany(), null);
    assert.equal(store.getEmployee("nobody"), null);
    assert.deepEqual(store.listQueuedTasks(), []);
    assert.throws(() => store.listEmployees(), /no company is loaded/u);
    assert.throws(
      () => store.createTask({ origin: "founder", title: "No" }),
      /no company is loaded/u,
    );
  });

  it("rejects a second founding without touching the save", () => {
    foundAcme();
    const before = saveSnapshot(companyDir());

    assert.throws(() => foundAcme(), /already active/u);

    assert.equal(store.getCompany()?.name, "Acme");
    assert.deepEqual(saveSnapshot(companyDir()), before);
  });

  for (const failure of ["a COMPANY.md that does not parse", "no COMPANY.md"]) {
    it(`starts no company, and founds none over it, when the save holds ${failure}`, () => {
      foundAcme([], { budget: { capUsd: 0, mode: "capped" } });
      const employee = store.createEmployee(recruit("Priya"));
      const task = store.createTask({ origin: "founder", title: "Waiting" });
      store.claimTask(task.id, employee.id);

      if (failure === "no COMPANY.md") {
        rmSync(companyFile());
      } else {
        writeFileSync(companyFile(), "corrupt company file");
      }

      const before = saveSnapshot(companyDir());

      const report = store.initStore();

      assert.equal(report.skipped.length, 1);
      assert.partialDeepStrictEqual(report.skipped, [
        { kind: "company", newerBuild: false, path: companyFile() },
      ]);
      assert.equal(store.getCompany(), null);
      assert.deepEqual(store.listQueuedTasks(), []);
      scheduler.tick();
      assert.throws(() => foundAcme(), /loaded or repaired/u);
      assert.deepEqual(saveSnapshot(companyDir()), before);
    });
  }

  it("founds beside a save of this build's format moved out of company/", () => {
    foundAcme();
    renameSync(companyDir(), path.join(root, "old-acme"));

    assert.deepEqual(store.initStore(), { skipped: [] });
    foundAcme();

    assert.equal(store.getCompany()?.name, "Acme");
    assert.equal(existsSync(path.join(root, "old-acme", "COMPANY.md")), true);
  });
});

describe("the digest", () => {
  const inRun = { employeeId: "priya", runId: "r1", taskId: "t1" };

  it("folds what happens after a look, and reading it is the next look", () => {
    foundAcme();
    assert.equal(store.takeDigest(), null);
    store.logActivity({ ...inRun, createdAt: 1, kind: "ship", message: "v0 shipped" }, true);
    store.logActivity(
      {
        ...inRun,
        createdAt: 2,
        kind: "run.end",
        payload: {
          costUsd: 0.25,
          outcome: { kind: "done" },
          settled: "done",
          summary: "done",
        },
      },
      true,
    );
    store.logActivity(
      {
        createdAt: 3,
        employeeId: "mira",
        kind: "org.hired",
        payload: { by: "lead", name: "Mira", title: "PM" },
      },
      true,
    );
    store.logActivity(
      { ...inRun, createdAt: 4, kind: "task.dead", payload: { attempts: 3, error: "boom" } },
      true,
    );
    store.logActivity({ ...inRun, createdAt: 5, kind: "message", message: "not counted" }, true);

    const digest = store.takeDigest();
    assert.ok(digest !== null);
    const { dead, hired, released, runs, shipped, ships, spentUsd } = digest;
    assert.deepEqual(
      { dead, hired, released, runs, shipped, ships, spentUsd },
      {
        dead: 1,
        hired: ["Mira"],
        released: [],
        runs: 1,
        shipped: 1,
        ships: ["v0 shipped"],
        spentUsd: 0.25,
      },
    );
    const again = store.takeDigest();
    assert.ok(again !== null);
    assert.deepEqual(
      { runs: again.runs, shipped: again.shipped, ships: again.ships },
      { runs: 0, shipped: 0, ships: [] },
    );
  });

  it("survives a restart mid-absence", () => {
    foundAcme();
    store.markSeen(1234);
    store.logActivity({ ...inRun, createdAt: 2000, kind: "ship", message: "while closed" }, true);
    store.initStore();
    const digest = store.takeDigest();
    assert.ok(digest !== null);
    const { ships, since } = digest;
    assert.deepEqual({ ships, since }, { ships: ["while closed"], since: 1234 });
  });

  it("still counts, and the event still goes out, when its file cannot be written", (t) => {
    foundAcme();
    store.markSeen(1);
    rmSync(sinceLastLookFile());
    mkdirSync(sinceLastLookFile());
    const heard: ActivityEvent["kind"][] = [];

    const listen = (event: ActivityEvent) => {
      heard.push(event.kind);
    };

    activityEvents.on("activity", listen);
    const logged = t.mock.method(console, "error");

    try {
      publishActivity({
        ...inRun,
        kind: "run.end",
        payload: { costUsd: 0.25, outcome: { kind: "done" }, settled: "done", summary: "done" },
      });
      assert.partialDeepStrictEqual(store.takeDigest(), { runs: 1, since: 1, spentUsd: 0.25 });
      assert.ok(faultReported(logged, "save the digest"));
    } finally {
      activityEvents.off("activity", listen);
      logged.mock.restore();
    }

    assert.deepEqual(heard, ["run.end"]);
  });
});

describe("what a run leaves behind", () => {
  it("is kept beside the agent, never in its instructions, and survives a restart", () => {
    const company = foundAcme();
    const emp = store.createEmployee(recruit("Priya"));
    const instructions = path.join(companyDir(), "agents", emp.id, "AGENTS.md");
    const before = readFileSync(instructions, "utf-8");
    store.setRealMetrics({ revenue: 12.5, users: null });

    const session = {
      id: "session-1",
      instructionsDigest: "told-1",
      taskId: "launch",
      workspace: company.workspaceDir,
    };

    store.noteRunEnd(emp.id, [session]);

    assert.equal(readFileSync(instructions, "utf-8"), before);
    store.initStore();
    assert.partialDeepStrictEqual(store.getEmployee(emp.id), {
      lastRunMetrics: { revenueUsd: 12.5, users: null },
      sessions: [session],
    });
  });

  it("keeps their last ship, for a dialogue to build on without reading the log", () => {
    foundAcme();
    const emp = store.createEmployee(recruit("Priya"));
    const quiet = store.createTask({ origin: "founder", title: "Quiet" });
    finish(quiet.id, emp.id, "");
    assert.equal(store.getEmployee(emp.id)?.lastShip, null);

    const task = store.createTask({ origin: "founder", title: "Ship it" });
    finish(task.id, emp.id, "x".repeat(600));
    store.initStore();

    assert.deepEqual(store.getEmployee(emp.id)?.lastShip, {
      summary: "x".repeat(500),
      taskId: task.id,
      title: "Ship it",
    });
  });

  it("ships the work of someone released mid-run", () => {
    foundAcme();
    const emp = store.createEmployee(recruit("Priya"));
    const task = store.createTask({ origin: "founder", title: "Ship it" });
    store.claimTask(task.id, emp.id);
    store.lockTaskForRun(task.id, "run-1");
    store.archiveEmployee(emp.id);

    store.settleTask(task.id, "run-1", { kind: "done", summary: "shipped" });

    assert.deepEqual(
      store.shippingLog().map((t) => t.id),
      [task.id],
    );
  });
});

describe("recently shipped", () => {
  it("keeps the latest summaries for the next brief, across a restart", () => {
    foundAcme();

    for (let i = 0; i < 8; i += 1) {
      store.recordShip(null, `ship ${i}`);
    }

    store.markSeen(1);
    assert.deepEqual(readdirSync(path.join(companyDir(), "state")).toSorted(), [
      "recent-ships.json",
      "since-last-look.json",
    ]);
    store.initStore();
    assert.deepEqual(
      store.recentShips(),
      Array.from({ length: 6 }, (_, i) => `ship ${i + 2}`),
    );
  });
});

const dropLine = (taskId: string, line: RegExp) => {
  const file = path.join(tasksDir(), taskId, "TASK.md");
  writeFileSync(file, readFileSync(file, "utf-8").replace(line, ""));
};

describe("work a hand edit leaves no run or nobody holding", () => {
  it("queues a run whose TASK.md names no lock again, spending no attempt", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const t = store.createTask({ assigneeId: "priya", origin: "founder", title: "Ship it" });
    store.claimTask(t.id, "priya");
    store.lockTaskForRun(t.id, "run-1");
    dropLine(t.id, /\n {2}runId: .*/u);

    store.initStore();

    assert.partialDeepStrictEqual(store.getTask(t.id), {
      attempts: 0,
      state: { kind: "queued", lastError: "run lock lost", nextAttemptAt: null },
    });
  });

  for (const status of ["queued", "running"]) {
    it(`gives a ${status} task nobody holds back as work to pick up`, () => {
      foundAcme([hire("Mae"), hire("Priya")]);
      const t = store.createTask({ assigneeId: "priya", origin: "founder", title: "Ship it" });
      store.claimTask(t.id, "priya");

      if (status === "running") {
        store.lockTaskForRun(t.id, "run-1");
      }

      dropLine(t.id, /\n {2}assigneeId: .*/u);

      store.initStore();

      assert.partialDeepStrictEqual(store.getTask(t.id), {
        assigneeId: null,
        state: { kind: "todo" },
      });
    });
  }
});

describe("an answered ask", () => {
  it("is history superseded by its continuation, never a ship", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const ask = store.createTask({ origin: "founder", title: "Ship it" });
    block(ask.id, "priya");

    const next = store.resolveBlockedWithAnswer(ask.id, "yes");

    assert.partialDeepStrictEqual(next, { assigneeId: "priya", priority: "high" });
    assert.equal(store.getTask(ask.id), null);
    assert.equal(existsSync(path.join(shippedDir(), ask.id, "TASK.md")), true);
    assert.deepEqual(store.shippingLog(), []);
    assert.equal(store.getCompany()?.ships, 0);

    store.initStore();
    assert.equal(store.listShippedTasks().length, 1);
    assert.partialDeepStrictEqual(store.listShippedTasks(), [
      { id: ask.id, state: { by: next?.id, kind: "superseded" } },
    ]);
    assert.deepEqual(
      store.listOpenTasks().map((t) => t.id),
      [next?.id],
    );
  });

  it("drops its continuation once dead when its bet measures, since no retry of it would run", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const bet = launch(firstProduct().id);

    const ask = store.createTask({
      assigneeId: "priya",
      betId: bet.id,
      origin: "work",
      title: "Ask",
    });

    block(ask.id, "priya");
    const next = store.resolveBlockedWithAnswer(ask.id, "yes");

    if (!next) {
      throw new Error("the answer went nowhere");
    }

    writeDead(next.id, "boom");
    store.initStore();

    store.measureBet(bet.id, 0);

    assert.deepEqual(stateOf(next.id), { kind: "dropped", reason: "bet is measuring" });
  });

  it("hands its continuation the reason it existed", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const ask = store.createTask({ origin: "routine", title: "Playtest" });
    block(ask.id, "priya");

    const next = store.resolveBlockedWithAnswer(ask.id, "yes");
    store.initStore();

    assert.equal(next && store.getTask(next.id)?.origin, "routine");
  });

  it("is named on its continuation, so measuring, parking, a restart and a release read no history", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const bet = launch(firstProduct().id);

    const answered = (runId: string) => {
      const ask = store.createTask({ betId: bet.id, origin: "work", title: "Ask" });
      block(ask.id, "priya");
      const next = store.resolveBlockedWithAnswer(ask.id, "yes");

      if (!next) {
        throw new Error("the answer went nowhere");
      }

      assert.equal(next.answers, ask.id);
      store.claimTask(next.id, "priya");
      store.lockTaskForRun(next.id, runId);

      return next.id;
    };

    const parking = answered("run-2");
    const cutOff = answered("run-3");
    const unreadable = path.join(shippedDir(), "unreadable", "TASK.md");
    mkdirSync(path.dirname(unreadable), { recursive: true });
    writeFileSync(unreadable, "garbage");
    const historyRead = () => store.loadReport().skipped.some((s) => s.path === unreadable);

    store.measureBet(bet.id, 0);
    assert.deepEqual(store.parkTask(parking, "run-2", 0, "usage limit"), { kind: "parked" });
    assert.equal(historyRead(), false);
    store.initStore();
    assert.partialDeepStrictEqual(store.archiveEmployee("priya"), { dropped: 0, rehomed: 2 });
    assert.equal(historyRead(), false);

    assert.partialDeepStrictEqual(store.getTask(parking), {
      assigneeId: "mae",
      state: { kind: "queued" },
    });
    assert.partialDeepStrictEqual(store.getTask(cutOff), {
      assigneeId: "mae",
      state: { kind: "queued", lastError: "Interrupted by app restart" },
    });
    store.listShippedTasks();
    assert.equal(historyRead(), true);
  });
});

describe("the shipping log as served", () => {
  it("is one line per ship, newest first, with neither its brief nor an answered ask", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    mock.timers.enable({ apis: ["Date"], now: 1000 });

    try {
      const first = store.createTask({
        description: "the brief it ran on",
        origin: "founder",
        title: "First",
      });

      finish(first.id, "priya", "one");
      mock.timers.setTime(2000);
      const quiet = store.createTask({ origin: "founder", title: "Quiet" });
      finish(quiet.id, "priya", "");
      const ask = store.createTask({ origin: "founder", title: "Ask" });
      block(ask.id, "mae");
      store.resolveBlockedWithAnswer(ask.id, "yes");
      mock.timers.setTime(3000);
      const second = store.createTask({ origin: "founder", title: "Second" });
      finish(second.id, "mae", "two");
      store.initStore();

      assert.deepEqual(store.shippingLog(), [
        {
          assigneeId: "mae",
          completedAt: 3000,
          id: second.id,
          productId: null,
          summary: "two",
          title: "Second",
        },
        {
          assigneeId: "priya",
          completedAt: 1000,
          id: first.id,
          productId: null,
          summary: "one",
          title: "First",
        },
      ]);
    } finally {
      mock.timers.reset();
    }
  });
});

describe("founder approvals", () => {
  it("belong to the task they were given for, once", () => {
    foundAcme();
    store.grantApproval("continue-deploy", "vercel deploy --prod");
    assert.equal(store.holdsApproval("continue-deploy"), true);
    assert.equal(store.holdsApproval("someone-elses-task"), false);
    assert.equal(store.consumeApproval("someone-elses-task", "vercel deploy --prod"), false);
    assert.equal(store.consumeApproval("continue-deploy", "vercel deploy"), false);
    assert.equal(store.consumeApproval("continue-deploy", "vercel deploy --prod"), true);
    assert.equal(store.holdsApproval("continue-deploy"), false);
    assert.equal(store.consumeApproval("continue-deploy", "vercel deploy --prod"), false);
  });

  it("leave with a task that ended without using them", () => {
    foundAcme();
    store.grantApproval("continue-deploy", "vercel deploy --prod");
    store.revokeApprovals("continue-deploy");
    assert.equal(store.consumeApproval("continue-deploy", "vercel deploy --prod"), false);
  });

  it("leave with a run a restart ended, as they would had it settled", () => {
    foundAcme();
    const mae = store.createEmployee(recruit("Mae"));
    const t = store.createTask({ assigneeId: mae.id, origin: "founder", title: "Push it" });
    store.claimTask(t.id, mae.id);
    const interrupted = store.lockTaskForRun(t.id, "run-1");
    const waiting = store.createTask({ assigneeId: mae.id, origin: "founder", title: "Deploy" });
    store.claimTask(waiting.id, mae.id);

    if (!interrupted) {
      throw new Error("the run did not lock");
    }

    writeFileSync(
      path.join(tasksDir(), t.id, "TASK.md"),
      serializeDoc(taskToDoc({ ...interrupted, attempts: 4 })),
    );
    store.grantApproval(t.id, "git push origin main");
    store.grantApproval(waiting.id, "vercel deploy --prod");

    store.initStore();
    assert.equal(store.getTask(t.id)?.state.kind, "dead");
    assert.equal(store.holdsApproval(t.id), false);
    assert.equal(store.claimTask(t.id, mae.id)?.state.kind, "queued");
    assert.equal(store.consumeApproval(t.id, "git push origin main"), false);
    assert.equal(store.consumeApproval(waiting.id, "vercel deploy --prod"), true);
  });

  it("name a file that does not read at boot, and never write over it", () => {
    foundAcme();
    const edited = '[{"key": "git push", "taskId": ';
    writeFileSync(approvalsFile(), edited);

    const report = store.initStore();
    assert.equal(report.skipped.length, 1);
    assert.partialDeepStrictEqual(report.skipped, [{ kind: "approvals", path: approvalsFile() }]);
    assert.equal(store.holdsApproval("continue-deploy"), false);
    assert.throws(
      () => store.grantApproval("continue-deploy", "vercel deploy --prod"),
      /it will not be overwritten/u,
    );
    assert.equal(readFileSync(approvalsFile(), "utf-8"), edited);
  });
});

describe("the save format", () => {
  it("stamps what it writes", () => {
    foundAcme();
    assert.equal(parseDoc(readFileSync(companyFile(), "utf-8")).metadata.format, 18);
  });

  it("refuses a save a newer build wrote, and leaves it as it found it", () => {
    foundAcme();
    restamp(99);
    const before = saveSnapshot(companyDir());

    const report = store.initStore();

    assert.partialDeepStrictEqual(report.skipped[0], { kind: "company", newerBuild: true });
    assert.ok(report.skipped[0]?.error.includes("newer IdleBiz"));
    assert.equal(store.getCompany(), null);
    assert.deepEqual(saveSnapshot(companyDir()), before);
  });

  for (const { stamp, stamped } of [
    { stamp: () => restamp(10), stamped: "an older format" },
    {
      stamp: () => {
        writeFileSync(
          companyFile(),
          readFileSync(companyFile(), "utf-8").replace(/\n {2}format: \d+/u, ""),
        );
      },
      stamped: "no format",
    },
  ]) {
    it(`refuses a save stamped with ${stamped}, and leaves it as it found it`, () => {
      foundAcme();
      stamp();
      const before = saveSnapshot(companyDir());

      const report = store.initStore();

      assert.partialDeepStrictEqual(report.skipped[0], { kind: "company", newerBuild: false });
      assert.ok(report.skipped[0]?.error.includes("pre-release IdleBiz"));
      assert.equal(store.getCompany(), null);
      assert.deepEqual(saveSnapshot(companyDir()), before);
    });
  }

  it("leaves alone a package written in a schema it does not read", () => {
    foundAcme();
    const dir = path.join(companyDir(), "routines", "foreign");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, "ROUTINE.md"),
      '---\nname: "Foreign"\nschema: "agentcompanies/v9"\nslug: "foreign"\nmetadata:\n  intervalHours: 1\n---\nhi\n',
    );
    const report = store.initStore();
    assert.ok(report.skipped[0]?.error.includes("agentcompanies/v9"));
    assert.ok(
      !store
        .listRoutines()
        .map((r) => r.id)
        .includes("foreign"),
    );
  });

  it("skips a routine it could not read, and leaves it as the founder wrote it", () => {
    foundAcme([], { businessType: "ecommerce", mission: "sell" });
    const dir = path.join(companyDir(), "routines");
    assert.deepEqual(readdirSync(dir), ["store-audit"]);
    const file = path.join(dir, "store-audit", "ROUTINE.md");
    const edited = "---\nbroken: [\n---\nMy own checklist.\n";
    writeFileSync(file, edited);

    const report = store.initStore();
    assert.deepEqual(
      report.skipped.map((s) => s.kind),
      ["routine"],
    );
    assert.equal(readFileSync(file, "utf-8"), edited);
    assert.deepEqual(store.listRoutines(), []);
    assert.deepEqual(readdirSync(dir), ["store-audit"]);
  });

  it("hands a leaver's dead letter to the lead it elects for a save that names none", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const dead = store.createTask({ assigneeId: "priya", origin: "founder", title: "Side work" });
    writeDead(dead.id, "boom");
    rmSync(employeeAgentDir("priya"), { recursive: true });
    const file = path.join(companyDir(), "COMPANY.md");
    writeFileSync(file, readFileSync(file, "utf-8").replace(/\n {2}leaderId: .*/u, ""));

    store.initStore();
    assert.equal(store.requireCompany().leaderId, "mae");
    assert.partialDeepStrictEqual(store.getTask(dead.id), {
      assigneeId: "mae",
      state: { kind: "dead" },
    });
  });

  it("keeps a lead whose AGENTS.md it could not read, who leads again once it reads", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const lead = store.requireCompany().leaderId;

    if (lead === null) {
      throw new Error("founding elected no lead");
    }

    const file = path.join(employeeAgentDir(lead), "AGENTS.md");
    const written = readFileSync(file, "utf-8");
    writeFileSync(file, written.replace(/runner: "?claude"?/u, "runner: clod"));
    const company = readFileSync(companyFile(), "utf-8");

    const { skipped } = store.initStore();
    assert.equal(skipped.length, 1);
    assert.partialDeepStrictEqual(skipped, [{ kind: "employee", path: file }]);
    assert.equal(store.requireCompany().leaderId, lead);
    assert.equal(readFileSync(companyFile(), "utf-8"), company);

    writeFileSync(file, written);
    store.initStore();
    assert.equal(store.requireCompany().leaderId, lead);
    assert.notEqual(store.getEmployee(lead), null);
  });
});
