import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { KILL_GRACE_MS, windowEnd } from "@repo/domain/bets";
import { runPreamble } from "../prompts/briefs.ts";
import * as store from "./store.ts";
import {
  policyFile,
  productsDir,
  retiredDir,
  sharedDir,
  shippedDir,
  taskFile,
  betFile,
  productWorkspace,
} from "../paths.ts";
import { refuseWritesTo } from "../test-support/refused-writes.ts";
import { foundAcme, freshSave, hire } from "../test-support/save.ts";
import { firstProduct, launch, recruit, stateOf, writeDead } from "../test-support/store.ts";

freshSave();

const workOn = (betId: string) => {
  const priya = store.createEmployee(recruit("Priya"));

  const task = (title: string, run: "queue" | "start" | "ask" | null) => {
    const t = store.createTask({ assigneeId: priya.id, betId, origin: "work", title });

    if (run !== null) {
      store.claimTask(t.id, priya.id);
    }

    if (run === "start" || run === "ask") {
      store.lockTaskForRun(t.id, `run-${t.id}`);
    }

    if (run === "ask") {
      store.settleTask(t.id, `run-${t.id}`, {
        ask: { question: "Ship it?", type: "question" },
        kind: "blocked",
        summary: null,
      });
    }

    return t.id;
  };

  const ids = [
    task("Todo", null),
    task("Queued", "queue"),
    task("Running", "start"),
    task("Asked", "ask"),
  ];

  return () => ids.map((id) => stateOf(id)?.kind);
};

const askShipIt = (taskId: string) =>
  store.settleTask(taskId, "run-1", {
    ask: { question: "Ship it?", type: "question" },
    kind: "blocked",
    summary: null,
  });

const running = (betId: string, employeeId: string) => {
  const t = store.createTask({ assigneeId: employeeId, betId, origin: "work", title: "Post it" });
  store.claimTask(t.id, employeeId);
  store.lockTaskForRun(t.id, "run-1");

  return t.id;
};

describe("bets", () => {
  it("gives a users bet a path of its own and refuses one another bet already covers", () => {
    foundAcme();
    const product = firstProduct();
    const bet = launch(product.id);
    assert.partialDeepStrictEqual(bet, {
      claim: { landingPath: `/b/${bet.id}`, metric: "users" },
      reading: null,
      state: { kind: "open" },
    });
    assert.notEqual(launch(product.id, "/guides").id, bet.id);
    assert.throws(() => launch(product.id, "/guides/late-fees"), /already counts visitors/u);
  });

  it("refuses a product a fourth live bet until a verdict frees its room", () => {
    foundAcme();
    const product = firstProduct();
    const [first] = [launch(product.id), launch(product.id), launch(product.id)];
    assert.throws(
      () => launch(product.id),
      /Acme already carries 3 live bets; wait for a verdict or kill one first\./u,
    );
    store.killBet(first.id, "dud", 0);
    assert.deepEqual(launch(product.id).state, { kind: "open" });
  });

  for (const landingPath of ["/", "/b", "/b/launch-post"]) {
    it(`refuses a named ${landingPath}, which counts visitors no new bet brought`, () => {
      foundAcme();
      const product = firstProduct();
      launch(product.id);
      assert.throws(() => launch(product.id, landingPath), /did not bring/u);
    });
  }

  it("keeps a section a closed bet named, since its links still send visitors there", () => {
    foundAcme();
    const product = firstProduct();
    store.killBet(launch(product.id, "/guides").id, "dud", 0);
    assert.throws(() => launch(product.id, "/guides"), /is closed, but its links still send/u);
    assert.deepEqual(launch(product.id, "/tools").claim, {
      landingPath: "/tools",
      metric: "users",
    });
  });

  it("is judged by what it brought in, and the verdict survives a restart", () => {
    foundAcme();
    const bet = launch(firstProduct().id);
    store.recordBetSpend(bet.id, 2);
    assert.deepEqual(store.judgeBets(0, 0), []);
    assert.equal(store.measureBet(bet.id, 0).state.kind, "measuring");
    store.setBetReading(bet.id, 60, 1);
    store.setBetReading(bet.id, null, 1);
    assert.deepEqual(
      store.judgeBets(1, 0).map((b) => b.state.kind),
      ["won"],
    );
    assert.deepEqual(store.judgeBets(2, 0), []);
    assert.equal(existsSync(betFile(bet.id)), true);
    store.initStore();
    assert.partialDeepStrictEqual(store.getBet(bet.id), {
      reading: 60,
      spentUsd: 2,
      state: { kind: "won", moved: 60 },
    });
  });

  it("skips and reports a BET.md whose state it cannot read, rather than reopen it", () => {
    foundAcme();
    const bet = launch(firstProduct().id);
    store.killBet(bet.id, "dud", 0);
    const file = betFile(bet.id);
    writeFileSync(file, readFileSync(file, "utf-8").replace(/\n {2}closedAt: .*/u, ""));

    const report = store.initStore();

    assert.equal(report.skipped.length, 1);
    assert.partialDeepStrictEqual(report.skipped, [{ kind: "bet", path: file }]);
    assert.equal(store.getBet(bet.id), null);
  });

  it("keeps spend its save refused, and the bet's next write carries it", () => {
    foundAcme();
    const bet = launch(firstProduct().id);
    const undo = refuseWritesTo(betFile(bet.id));

    try {
      assert.throws(() => store.recordBetSpend(bet.id, 1.5));
    } finally {
      undo();
    }

    assert.equal(store.getBet(bet.id)?.spentUsd, 1.5);
    store.setBetReading(bet.id, 10, 1);
    store.initStore();
    assert.partialDeepStrictEqual(store.getBet(bet.id), { reading: 10, spentUsd: 1.5 });
  });

  it("keeps a tuned policy across a restart", () => {
    foundAcme();
    mkdirSync(path.dirname(policyFile()), { recursive: true });
    writeFileSync(policyFile(), JSON.stringify({ explore: 0.5 }));
    store.initStore();
    assert.deepEqual(store.allocationPolicy(), { explore: 0.5 });
  });

  it("kills a closed window only on a reading taken after it, and stamps a quiet bet once", () => {
    foundAcme();
    const bet = launch(firstProduct().id);
    store.setBetReading(bet.id, 20, 5);
    store.measureBet(bet.id, 0);
    const until = windowEnd(bet, 0);
    store.setBetReading(bet.id, 20, until - 1);
    assert.equal(store.getBet(bet.id)?.readAt, 5);
    assert.deepEqual(store.judgeBets(until + 1, 0), []);
    assert.deepEqual(store.judgeBets(until + KILL_GRACE_MS, null), []);
    store.setBetReading(bet.id, 20, until + 1);
    store.setBetReading(bet.id, 20, until + 2);
    assert.equal(store.getBet(bet.id)?.readAt, until + 1);
    const judged = store.judgeBets(until + 3, null);
    assert.equal(judged.length, 1);
    assert.partialDeepStrictEqual(judged, [{ state: { kind: "killed", moved: 20 } }]);
  });

  it("counts a bet's queued and running work as in flight", () => {
    foundAcme();
    const bet = launch(firstProduct().id);
    workOn(bet.id);
    assert.deepEqual(store.runsInFlight(), new Map([[bet.id, 2]]));
  });

  it("drops a measuring bet's unstarted work, but keeps what waits on the founder", () => {
    foundAcme();
    const bet = launch(firstProduct().id);
    const states = workOn(bet.id);
    store.measureBet(bet.id, 0);
    assert.deepEqual(states(), ["dropped", "dropped", "running", "blocked"]);
    assert.deepEqual(store.listShippedTasks().find((t) => t.title === "Queued")?.state, {
      kind: "dropped",
      reason: "bet is measuring",
    });
  });

  it("drops a killed bet's waiting work, the founder's asks included", () => {
    foundAcme();
    const bet = launch(firstProduct().id);
    const states = workOn(bet.id);
    store.killBet(bet.id, "dud", 0);
    assert.deepEqual(states(), ["dropped", "dropped", "running", "dropped"]);
  });

  it("shelves dropped work as history the Inbox cannot revive, not as a failure", () => {
    foundAcme();
    const bet = launch(firstProduct().id);
    const priya = store.createEmployee(recruit("Priya"));

    const task = store.createTask({
      assigneeId: priya.id,
      betId: bet.id,
      origin: "work",
      title: "Post it",
    });

    store.killBet(bet.id, "dud", 0);

    assert.equal(store.getTask(task.id), null);
    assert.equal(store.claimTask(task.id, priya.id), null);
    assert.deepEqual(store.queryTasks({ status: ["blocked", "dead"] }), []);
    store.initStore();
    assert.equal(existsSync(path.join(shippedDir(), task.id, "TASK.md")), true);
    assert.equal(store.listShippedTasks().length, 1);
    assert.partialDeepStrictEqual(store.listShippedTasks(), [
      { completedAt: 0, id: task.id, state: { kind: "dropped", reason: "bet killed" } },
    ]);
    assert.deepEqual(store.shippingLog(), []);
  });

  for (const { event, reason, stop } of [
    {
      event: "measured",
      reason: "bet is measuring",
      stop: (id: string) => store.measureBet(id, 0),
    },
    { event: "killed", reason: "bet killed", stop: (id: string) => store.killBet(id, "dud", 0) },
  ]) {
    it(`drops a dead letter into history once its bet is ${event}, since no retry could run it`, () => {
      foundAcme();
      const bet = launch(firstProduct().id);
      const priya = store.createEmployee(recruit("Priya"));

      const task = store.createTask({
        assigneeId: priya.id,
        betId: bet.id,
        origin: "work",
        title: "Post",
      });

      writeDead(task.id, "boom");
      store.initStore();

      stop(bet.id);

      assert.deepEqual(store.queryTasks({ status: ["dead"] }), []);
      assert.partialDeepStrictEqual(stateOf(task.id), { kind: "dropped", reason });
    });
  }

  it("drops a dead letter into history once its product retired, on a bet or on none", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    const bet = launch(side.id);

    const onBet = store.createTask({
      assigneeId: "mae",
      betId: bet.id,
      origin: "work",
      productId: side.id,
      title: "Post",
    });

    const onNone = store.createTask({
      assigneeId: "mae",
      betId: null,
      origin: "founder",
      productId: side.id,
      title: "Ping",
    });

    writeDead(onBet.id, "boom");
    writeDead(onNone.id, "boom");
    store.initStore();
    store.killProduct(side.id, "dud", null);

    assert.deepEqual(store.queryTasks({ status: ["dead"] }), []);
    assert.partialDeepStrictEqual(stateOf(onBet.id), {
      kind: "dropped",
      reason: "product retired",
    });
    assert.partialDeepStrictEqual(stateOf(onNone.id), {
      kind: "dropped",
      reason: "product retired",
    });
  });

  it("drops the retiring run's own work when it fails, parks, asks or is cut off, never queueing it without its product", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const side = store.createProduct({ description: "a side bet", name: "Side" });

    const run = (title: string) => {
      const t = store.createTask({
        assigneeId: "mae",
        betId: null,
        origin: "propose",
        productId: side.id,
        title,
      });

      store.claimTask(t.id, "mae");
      store.lockTaskForRun(t.id, `run-${title}`);

      return t.id;
    };

    const failing = run("fail");
    const parking = run("park");
    const asking = run("ask");
    const cut = run("cut");
    store.killProduct(side.id, "dud", "mae");

    assert.deepEqual(store.failTask(failing, "run-fail", "boom"), { kind: "dropped" });
    assert.deepEqual(store.parkTask(parking, "run-park", 0, "usage limit"), { kind: "dropped" });
    assert.deepEqual(
      store.settleTask(asking, "run-ask", {
        ask: { question: "Ship it?", type: "question" },
        kind: "blocked",
        summary: null,
      }),
      { kind: "dropped" },
    );
    store.initStore();

    for (const id of [failing, parking, asking, cut]) {
      assert.deepEqual(stateOf(id), { kind: "dropped", reason: "product retired" });
    }
  });

  it("drops the waiting work of a bet the evaluator closes, and only that bet's", () => {
    foundAcme();
    const product = firstProduct();
    const bet = launch(product.id);
    const other = launch(product.id);
    const states = workOn(bet.id);
    const untouched = store.createTask({ betId: other.id, origin: "work", title: "Elsewhere" });
    store.setBetReading(bet.id, 60, 1);
    assert.deepEqual(
      store.judgeBets(1, 0).map((b) => b.state.kind),
      ["won"],
    );
    assert.deepEqual(states(), ["dropped", "dropped", "running", "dropped"]);
    assert.equal(store.getTask(untouched.id)?.state.kind, "todo");
  });

  it("announces a verdict whose work's save refuses the drop, and never runs that work", (t) => {
    foundAcme();
    const product = firstProduct();
    const bet = launch(product.id);
    const priya = store.createEmployee(recruit("Priya"));

    const stuck = store.createTask({
      assigneeId: priya.id,
      betId: bet.id,
      origin: "work",
      title: "Post it",
    });

    const dropped = store.createTask({
      assigneeId: priya.id,
      betId: bet.id,
      origin: "work",
      title: "Tweet it",
    });

    store.claimTask(stuck.id, priya.id);
    store.setBetReading(bet.id, 60, 1);
    const undo = refuseWritesTo(taskFile(stuck.id));
    t.mock.method(console, "error");

    try {
      assert.deepEqual(
        store.judgeBets(1, 0).map((b) => b.state.kind),
        ["won"],
      );
    } finally {
      undo();
      mock.restoreAll();
    }

    assert.deepEqual(stateOf(dropped.id), { kind: "dropped", reason: "bet closed" });
    assert.equal(stateOf(stuck.id)?.kind, "queued");
    assert.equal(store.lockTaskForRun(stuck.id, "run-1"), null);
    assert.deepEqual(stateOf(stuck.id), { kind: "dropped", reason: "bet closed" });
  });

  it("drops a run's task when its bet stops taking work while it runs", () => {
    foundAcme();
    const product = firstProduct();
    const killed = launch(product.id);
    const measured = launch(product.id);
    const priya = store.createEmployee(recruit("Priya"));
    const failing = running(killed.id, priya.id);
    const parking = running(measured.id, priya.id);
    store.killBet(killed.id, "dud", 0);
    store.measureBet(measured.id, 0);

    assert.deepEqual(store.failTask(failing, "run-1", "boom"), { kind: "dropped" });
    assert.deepEqual(store.parkTask(parking, "run-1", 0, "usage limit"), { kind: "dropped" });
    assert.equal(store.getTask(failing), null);
    assert.equal(store.getTask(parking), null);
    assert.deepEqual(stateOf(failing), { kind: "dropped", reason: "bet closed" });
    assert.deepEqual(stateOf(parking), { kind: "dropped", reason: "bet is measuring" });
  });

  it("drops a run's ask once its bet has closed, but keeps one on a measuring bet", () => {
    foundAcme();
    const product = firstProduct();
    const killed = launch(product.id);
    const measured = launch(product.id);
    const priya = store.createEmployee(recruit("Priya"));
    const onKilled = running(killed.id, priya.id);
    const onMeasured = running(measured.id, priya.id);
    store.killBet(killed.id, "dud", 0);
    store.measureBet(measured.id, 0);
    assert.deepEqual(askShipIt(onKilled), { kind: "dropped" });
    assert.equal(askShipIt(onMeasured)?.kind, "blocked");
    assert.equal(store.getTask(onKilled), null);
    assert.deepEqual(stateOf(onKilled), { kind: "dropped", reason: "bet closed" });
    assert.equal(store.resolveBlockedWithAnswer(onKilled, "yes"), null);
    assert.equal(store.getTask(onMeasured)?.state.kind, "blocked");
  });

  it("puts a failed or parked run's task back on the queue while its bet is open", () => {
    foundAcme();
    const bet = launch(firstProduct().id);
    const priya = store.createEmployee(recruit("Priya"));
    const failing = running(bet.id, priya.id);
    const parking = running(bet.id, priya.id);

    assert.partialDeepStrictEqual(store.failTask(failing, "run-1", "boom"), {
      attempts: 1,
      kind: "retry",
    });
    assert.deepEqual(store.parkTask(parking, "run-1", 0, "usage limit"), { kind: "parked" });
    assert.partialDeepStrictEqual(store.getTask(failing)?.state, {
      kind: "queued",
      lastError: "boom",
    });
    assert.partialDeepStrictEqual(store.getTask(parking)?.state, {
      kind: "queued",
      nextAttemptAt: 0,
    });
  });

  it("drops a run cut off by a restart once its bet stops taking work, and re-queues one on an open bet", () => {
    foundAcme();
    const product = firstProduct();
    const measured = launch(product.id);
    const open = launch(product.id);
    const priya = store.createEmployee(recruit("Priya"));
    const stopped = running(measured.id, priya.id);
    const live = running(open.id, priya.id);
    store.measureBet(measured.id, 0);

    store.initStore();

    assert.equal(store.getTask(stopped), null);
    assert.equal(store.listShippedTasks().length, 1);
    assert.partialDeepStrictEqual(store.listShippedTasks(), [
      { attempts: 0, id: stopped, state: { kind: "dropped", reason: "bet is measuring" } },
    ]);
    assert.partialDeepStrictEqual(store.getTask(live), {
      attempts: 1,
      state: { kind: "queued", lastError: "Interrupted by app restart" },
    });
  });

  it("keeps the founder's answered step queued when its bet starts measuring, as it keeps an unanswered ask", () => {
    foundAcme();
    const bet = launch(firstProduct().id);
    const priya = store.createEmployee(recruit("Priya"));
    const ask = running(bet.id, priya.id);
    store.settleTask(ask, "run-1", {
      ask: { question: "Ship it?", type: "question" },
      kind: "blocked",
      summary: null,
    });
    const next = store.resolveBlockedWithAnswer(ask, "yes");

    if (!next) {
      throw new Error("the answer went nowhere");
    }

    store.claimTask(next.id, priya.id);

    store.measureBet(bet.id, 0);

    assert.equal(store.getTask(next.id)?.state.kind, "queued");
  });

  it("drops the founder's answered step on a measuring bet when it fails, beyond the Inbox's reach", () => {
    foundAcme();
    const bet = launch(firstProduct().id);
    const priya = store.createEmployee(recruit("Priya"));
    const ask = running(bet.id, priya.id);
    store.settleTask(ask, "run-1", {
      ask: { question: "Ship it?", type: "question" },
      kind: "blocked",
      summary: null,
    });
    store.measureBet(bet.id, 0);
    const next = store.resolveBlockedWithAnswer(ask, "yes");

    if (!next) {
      throw new Error("the answer went nowhere");
    }

    store.claimTask(next.id, priya.id);
    store.lockTaskForRun(next.id, "run-2");

    assert.equal(store.failTask(next.id, "run-2", "boom")?.kind, "dropped");
    assert.equal(store.claimTask(next.id, priya.id), null);
  });

  it("re-queues the founder's answered step on a measuring bet when its run parks or is cut off by a restart", () => {
    foundAcme();
    const bet = launch(firstProduct().id);
    const priya = store.createEmployee(recruit("Priya"));

    const answered = () => {
      const ask = running(bet.id, priya.id);
      store.settleTask(ask, "run-1", {
        ask: { question: "Ship it?", type: "question" },
        kind: "blocked",
        summary: null,
      });
      const next = store.resolveBlockedWithAnswer(ask, "yes");

      if (!next) {
        throw new Error("the answer went nowhere");
      }

      store.claimTask(next.id, priya.id);
      store.lockTaskForRun(next.id, "run-2");

      return next.id;
    };

    const parking = answered();
    const cutOff = answered();
    store.measureBet(bet.id, 0);

    assert.deepEqual(store.parkTask(parking, "run-2", 0, "usage limit"), { kind: "parked" });
    store.initStore();

    assert.partialDeepStrictEqual(store.getTask(parking)?.state, {
      kind: "queued",
      nextAttemptAt: 0,
    });
    assert.partialDeepStrictEqual(store.getTask(cutOff)?.state, {
      kind: "queued",
      lastError: "Interrupted by app restart",
    });
  });

  it("retires a product with its bets and open work, but never the last one", () => {
    foundAcme();
    const first = firstProduct();
    assert.throws(() => store.killProduct(first.id, "dud", null), /only product/u);
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    const bet = launch(side.id);

    const task = store.createTask({
      betId: bet.id,
      origin: "work",
      productId: side.id,
      title: "Post",
    });

    assert.deepEqual(
      store.killProduct(side.id, "no traction", null).map((b) => b.id),
      [bet.id],
    );
    assert.deepEqual(
      store.listProducts().map((p) => p.id),
      [first.id],
    );
    assert.partialDeepStrictEqual(store.getBet(bet.id)?.state, { kind: "killed" });
    assert.deepEqual(stateOf(task.id), { kind: "dropped", reason: "product retired" });
    assert.equal(existsSync(path.join(retiredDir(), side.id, "PRODUCT.md")), true);
    assert.equal(existsSync(path.join(productsDir(), side.id)), false);
    store.initStore();
    assert.deepEqual(
      store.listProducts().map((p) => p.id),
      [first.id],
    );
  });

  it("refuses a sixth live product, the founder's included, until one is retired", () => {
    foundAcme();
    const second = store.createProduct({ description: "Two", name: "Two" });

    for (const name of ["Three", "Four", "Five"]) {
      store.createProduct({ description: name, name });
    }

    const sixth = { description: "one too many", name: "Six" };
    assert.throws(
      () => store.createProduct(sixth),
      /The company already runs 5 products; kill_product one before starting another\./u,
    );
    assert.equal(store.listProducts().length, 5);
    store.killProduct(second.id, "no traction", null);
    assert.equal(store.createProduct(sixth).name, "Six");
  });

  it("refuses to retire a product a teammate's run is working in, but not the caller's own", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    const bet = launch(side.id);

    const task = store.createTask({
      assigneeId: "priya",
      betId: bet.id,
      origin: "work",
      productId: side.id,
      title: "Post",
    });

    store.claimTask(task.id, "priya");
    store.lockTaskForRun(task.id, "run-1");

    for (const by of [null, "mae"]) {
      assert.throws(() => store.killProduct(side.id, "dud", by), /Priya is mid-run on Side/u);
    }

    assert.equal(store.getBet(bet.id)?.state.kind, "open");
    assert.equal(existsSync(path.join(productsDir(), side.id, "PRODUCT.md")), true);
    assert.deepEqual(
      store.killProduct(side.id, "dud", "priya").map((b) => b.id),
      [bet.id],
    );
    assert.equal(store.getProduct(side.id), null);
  });

  it("retires the first product with its code, as any other; its successor is still pointed at shared/", () => {
    const co = foundAcme();
    const first = firstProduct();
    writeFileSync(path.join(first.workspaceDir, "index.html"), "the old app");
    const next = store.createProduct({ description: "the pivot", name: "Next" });
    store.killProduct(first.id, "no traction", null);
    const archived = path.join(retiredDir(), first.id);
    assert.equal(existsSync(path.join(archived, "PRODUCT.md")), true);
    assert.equal(
      readFileSync(path.join(archived, "workspace", "index.html"), "utf-8"),
      "the old app",
    );
    assert.equal(existsSync(path.join(productsDir(), first.id)), false);
    assert.equal(existsSync(co.workspaceDir), true);
    store.initStore();
    const company = store.requireCompany();
    assert.deepEqual(
      store.listProducts().map((p) => p.id),
      [next.id],
    );
    assert.ok(runPreamble(store.requireProduct(next.id), company, "").includes(sharedDir()));
  });

  it("hands a company left with no products a first one with a workspace of its own and nothing shipped", () => {
    foundAcme();
    const first = firstProduct();
    store.recordShip(first.id, "shipped");
    const next = store.createProduct({ description: "the pivot", name: "Next" });
    store.killProduct(first.id, "no traction", null);
    rmSync(path.join(productsDir(), next.id), { recursive: true });
    store.initStore();
    const [only, ...rest] = store.listProducts();
    assert.deepEqual(rest, []);
    assert.notEqual(only?.id, first.id);
    assert.partialDeepStrictEqual(only, { revenueUsd: null, ships: 0, users: null });
    assert.equal(only?.workspaceDir, productWorkspace(only?.id ?? ""));
    assert.equal(existsSync(only?.workspaceDir ?? ""), true);
    assert.equal(store.getCompany()?.ships, 1);
  });

  it("leaves a product boot could not read to the load report, and gives its code to no stand-in", () => {
    foundAcme();
    const first = firstProduct();
    const file = path.join(productsDir(), first.id, "PRODUCT.md");
    const written = readFileSync(file, "utf-8");
    writeFileSync(file, "garbage");

    const report = store.initStore();
    assert.deepEqual(
      report.skipped.map((s) => s.kind),
      ["product"],
    );
    assert.deepEqual(store.listProducts(), []);
    assert.deepEqual(readdirSync(productsDir()), [first.id]);

    writeFileSync(file, written);
    store.initStore();
    assert.deepEqual(
      store.listProducts().map((p) => p.id),
      [first.id],
    );
  });

  it("still counts a product boot could not read as the company's, so its paid orders are kept", () => {
    foundAcme();
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    writeFileSync(path.join(productsDir(), side.id, "PRODUCT.md"), "garbage");

    store.initStore();

    assert.equal(store.getProduct(side.id), null);
    assert.equal(store.madeProduct(side.id), true);
    assert.equal(store.madeProduct("elsewhere"), false);
  });

  it("holds queued work on a product boot could not read, rather than run it in shared/, until the file reads again", () => {
    foundAcme([hire("Mae"), hire("Priya")]);
    const side = store.createProduct({ description: "a side bet", name: "Side" });
    const task = store.createTask({ origin: "founder", productId: side.id, title: "Ship it" });
    store.claimTask(task.id, "priya");
    const file = path.join(productsDir(), side.id, "PRODUCT.md");
    const written = readFileSync(file, "utf-8");
    writeFileSync(file, "garbage");

    store.initStore();
    assert.equal(store.lockTaskForRun(task.id, "run-1"), null);
    assert.equal(stateOf(task.id)?.kind, "queued");

    writeFileSync(file, written);
    store.initStore();
    assert.equal(store.lockTaskForRun(task.id, "run-1")?.state.kind, "running");
  });
});
