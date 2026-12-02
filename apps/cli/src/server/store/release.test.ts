import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as store from "./store.ts";
import { alumniDir, taskFile, employeeAgentDir } from "../paths.ts";
import { refuseWritesTo } from "../test-support/refused-writes.ts";
import { foundAcme, freshSave, hire } from "../test-support/save.ts";
import { block, firstProduct, launch, stateOf, writeDead } from "../test-support/store.ts";

freshSave();

describe("a release", () => {
  it("never takes the lead, whose package stays where it is", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    assert.equal(store.getCompany()?.leaderId, "mae");
    assert.throws(() => store.archiveEmployee("mae"), /a lead is never released/u);
    assert.notEqual(store.getEmployee("mae"), null);
    assert.equal(store.getCompany()?.leaderId, "mae");
  });

  it("refuses a claim for anyone off the roster", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const task = store.createTask({ origin: "founder", title: "Ship it" });
    store.archiveEmployee("priya");
    assert.equal(store.claimTask(task.id, "ghost"), null);
    assert.equal(store.claimTask(task.id, "priya"), null);
    assert.equal(store.getTask(task.id)?.state.kind, "todo");
  });

  it("drops the leaver's unstarted work, holding no bet's run", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const bet = launch(firstProduct().id);

    const queued = store.createTask({
      assigneeId: "priya",
      betId: bet.id,
      origin: "work",
      title: "Post it",
    });

    store.claimTask(queued.id, "priya");

    const todo = store.createTask({
      assigneeId: "priya",
      origin: "founder",
      title: "Answer the founder",
    });

    assert.partialDeepStrictEqual(store.archiveEmployee("priya"), { dropped: 2, rehomed: 0 });

    assert.deepEqual(store.listQueuedTasks(), []);
    assert.equal(store.runsInFlight().get(bet.id), undefined);
    store.initStore();
    assert.deepEqual(store.listOpenTasks(), []);
    const released = { kind: "dropped", reason: "Priya was released" };
    assert.deepEqual(stateOf(queued.id), released);
    assert.deepEqual(stateOf(todo.id), released);
    assert.equal(store.claimTask(queued.id, "mae"), null);
  });

  it("hands the leaver's asks and dead letters to the lead, and drops an ask no bet funds", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const bet = launch(firstProduct().id);
    const funded = store.createTask({ betId: bet.id, origin: "work", title: "Post it" });
    block(funded.id, "priya");
    const ping = store.createTask({ origin: "founder", title: "Answer the founder" });
    block(ping.id, "priya");
    const dead = store.createTask({ assigneeId: "priya", origin: "founder", title: "Side work" });
    writeDead(dead.id, "boom");
    store.initStore();

    assert.partialDeepStrictEqual(store.archiveEmployee("priya"), { dropped: 1, rehomed: 2 });

    assert.partialDeepStrictEqual(store.getTask(funded.id), {
      assigneeId: "mae",
      state: { kind: "blocked" },
    });
    assert.equal(store.getTask(ping.id), null);
    assert.deepEqual(stateOf(ping.id), { kind: "dropped", reason: "Priya was released" });
    assert.equal(store.claimTask(dead.id, "mae")?.state.kind, "queued");
  });
});

describe("a release cut short", () => {
  it("hands on the leaver's work on the next boot", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const bet = launch(firstProduct().id);

    const ask = store.createTask({
      assigneeId: "priya",
      betId: bet.id,
      origin: "work",
      title: "Ask",
    });

    block(ask.id, "priya");
    const side = store.createTask({ assigneeId: "priya", origin: "founder", title: "Side work" });
    mkdirSync(alumniDir(), { recursive: true });
    renameSync(employeeAgentDir("priya"), path.join(alumniDir(), "priya"));

    store.initStore();

    assert.partialDeepStrictEqual(store.getTask(ask.id), {
      assigneeId: "mae",
      state: { kind: "blocked" },
    });
    assert.deepEqual(stateOf(side.id), { kind: "dropped", reason: "priya was released" });
  });

  it("hands on the rest when one task's save is refused, and that one on the next boot", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const bet = launch(firstProduct().id);

    const [stuck, rest] = ["First", "Second"].map((title) => {
      const t = store.createTask({ assigneeId: "priya", betId: bet.id, origin: "work", title });
      block(t.id, "priya");

      return t.id;
    });

    if (!stuck || !rest) {
      throw new Error("no asks");
    }

    const undo = refuseWritesTo(taskFile(stuck));

    try {
      assert.partialDeepStrictEqual(store.archiveEmployee("priya"), { rehomed: 1 });
    } finally {
      undo();
    }

    assert.equal(store.getTask(rest)?.assigneeId, "mae");

    store.initStore();

    assert.equal(store.getTask(stuck)?.assigneeId, "mae");
  });

  it("leaves the work of someone boot could not read on them", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const bet = launch(firstProduct().id);

    const ask = store.createTask({
      assigneeId: "priya",
      betId: bet.id,
      origin: "work",
      title: "Ask",
    });

    block(ask.id, "priya");
    writeFileSync(path.join(employeeAgentDir("priya"), "AGENTS.md"), "garbage");

    store.initStore();

    assert.equal(store.getTask(ask.id)?.assigneeId, "priya");
  });
});
