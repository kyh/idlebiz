import { partialMatchKey } from "@tanstack/react-query";
import type { QueryKey } from "@tanstack/react-query";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActivityEvent } from "@repo/domain/activity";
import type { Employee, RunOutcome, TeamMessage } from "@repo/domain/domain";
import { orpc } from "#/renderer/api.ts";
import { FEED_LINES, feedKey, joinFeed, reduceActivity, roomLines } from "./activity-reducer.ts";
import type { ActivityStep } from "./activity-reducer.ts";

const stamp = { createdAt: 0, id: 1 };
const inRun = { employeeId: "priya", runId: "r1", taskId: "t1" };

const employee = (id: string) =>
  ({
    createdAt: 0,
    deskIndex: 0,
    id,
    instructionsDigest: null,
    lastRunMetrics: null,
    lastShip: null,
    name: id,
    persona: "",
    role: "engineer",
    runner: "claude",
    session: null,
    spriteSeed: id,
    status: "idle",
    title: "Engineer",
  }) satisfies Employee;

const shipped = (id: number) =>
  ({
    ...inRun,
    createdAt: 0,
    id,
    kind: "ship",
    message: `ship ${id}`,
  }) satisfies Extract<ActivityEvent, { kind: "ship" }>;

const roomLine = (id: number, createdAt: number, text: string) =>
  ({
    createdAt,
    from: { kind: "founder" },
    id,
    text,
  }) satisfies TeamMessage;

const held = { activity: [], feed: [] };
const roster = [employee("priya"), employee("mae")];
const working: Employee = { ...employee("priya"), status: "working" };

const TASKS = [orpc.tasks.key(), orpc.employees.options.key()];

const refetches = (step: ActivityStep, queryKey: QueryKey) =>
  step.refetch.some((filter) => partialMatchKey(queryKey, filter));

const endedOn = (outcome: RunOutcome) =>
  ({
    ...stamp,
    ...inRun,
    kind: "run.end",
    payload: { costUsd: 0, outcome, settled: "queued", summary: "" },
  }) satisfies ActivityEvent;

describe("reduceActivity", () => {
  it("raises an ask in the inbox the moment the office shows it", () => {
    const ask: ActivityEvent = {
      ...stamp,
      ...inRun,
      kind: "run.ask",
      payload: { ask: { question: "Ship it?", type: "question" } },
    };

    assert.deepEqual(reduceActivity(held, ask).refetch, TASKS);
  });

  it("says in #team what a teammate waits on the founder for", () => {
    const ask: ActivityEvent = {
      ...stamp,
      ...inRun,
      kind: "run.ask",
      payload: {
        ask: {
          action: "Buy acme.dev",
          draft: null,
          instructions: "Any registrar.",
          type: "action",
        },
      },
    };

    assert.deepEqual(reduceActivity(held, ask).heard.feed, [{ event: ask, kind: "news" }]);
  });

  it("clears a resolved ask from the inbox the moment it resumes", () => {
    const resumed: ActivityEvent = {
      ...stamp,
      employeeId: "priya",
      kind: "status",
      message: "queued",
      taskId: "t1",
    };

    assert.deepEqual(reduceActivity(held, resumed).refetch, TASKS);
  });

  it("refetches only what an event moved", () => {
    const pulse: ActivityEvent = {
      ...stamp,
      kind: "metrics.pulse",
      payload: { revenue: 1, users: 2 },
    };

    const killed: ActivityEvent = {
      ...stamp,
      employeeId: null,
      kind: "product.killed",
      message: "Side",
      payload: { productId: "side", reason: "dud" },
    };

    assert.deepEqual(reduceActivity(held, pulse).refetch, [
      orpc.company.key(),
      orpc.products.key(),
      orpc.bets.key(),
      orpc.stripe.keyStatus.key(),
    ]);
    assert.deepEqual(reduceActivity(held, killed).refetch, [
      orpc.products.key(),
      orpc.bets.key(),
      ...TASKS,
    ]);

    const named: ActivityEvent = {
      ...stamp,
      employeeId: "mae",
      kind: "product.named",
      message: "Ledgerly",
      payload: { productId: "side" },
    };

    assert.deepEqual(reduceActivity(held, named).refetch, [orpc.products.key()]);
    const said: ActivityEvent = { ...stamp, ...inRun, kind: "message", message: "On it" };
    assert.deepEqual(reduceActivity(held, said).refetch, []);
  });

  it("fetches again what it patched, for what the read it cancelled carried", () => {
    const started: ActivityEvent = { ...stamp, ...inRun, kind: "run.start" };

    const napping: ActivityEvent = {
      ...stamp,
      ...inRun,
      kind: "runner.resting",
      payload: { cause: "usage-limit", error: "You've hit your limit", runner: "claude", until: 5 },
    };

    assert.deepEqual(reduceActivity(held, started).refetch, [orpc.employees.list.key()]);
    const rested = reduceActivity(held, napping);
    assert.deepEqual(rested.patch.resting?.({ codex: 9 }), { claude: 5, codex: 9 });
    assert.deepEqual(rested.refetch, [orpc.agents.resting.key()]);
  });

  it("refetches the work a bet dropped when it stopped taking any", () => {
    const measured: ActivityEvent = {
      ...stamp,
      kind: "bet.changed",
      message: "Launch post",
      payload: { betId: "launch-post", state: { kind: "measuring", until: 1 } },
    };

    assert.deepEqual(reduceActivity(held, measured).refetch, [orpc.bets.key(), ...TASKS]);
  });

  it("reads an employee's open work again on any event that can move it, theirs or the company's", () => {
    const dialogue = orpc.tasks.list.queryKey({
      input: { assigneeId: "priya", status: ["queued", "running", "blocked"] },
    });

    const options = orpc.employees.options.queryKey({ input: { employeeId: "priya" } });

    const moves: ActivityEvent[] = [
      { ...stamp, employeeId: "priya", kind: "status", message: "running", taskId: "t1" },
      {
        ...stamp,
        kind: "bet.changed",
        message: "Launch",
        payload: { betId: "b1", state: { closedAt: 0, kind: "killed", moved: 0, reason: "" } },
      },
      {
        ...stamp,
        employeeId: "ada",
        kind: "product.killed",
        message: "Retired",
        payload: { productId: "p1", reason: "flat" },
      },
      {
        ...stamp,
        employeeId: "ada",
        kind: "org.released",
        payload: { by: "founder", name: "Ada", reason: "" },
      },
    ];

    for (const moved of moves) {
      const step = reduceActivity(held, moved);
      assert.equal(refetches(step, dialogue), true, moved.kind);
      assert.equal(refetches(step, options), true, moved.kind);
    }
  });

  it("reads the room again for a line said, which the team panel shows in full", () => {
    const line: ActivityEvent = {
      ...stamp,
      employeeId: null,
      kind: "chat",
      message: "ship it",
      payload: { from: { kind: "founder" }, line: 7, to: null },
    };

    const step = reduceActivity(held, line);
    assert.equal(
      refetches(step, orpc.team.messages.queryKey({ input: { limit: FEED_LINES } })),
      true,
    );
    assert.equal(refetches(step, orpc.tasks.shipped.queryKey()), false);
  });

  it("sets to work the one employee a run starts for, and nobody else", () => {
    const started: ActivityEvent = { ...stamp, ...inRun, kind: "run.start" };
    const { patch } = reduceActivity(held, started);
    assert.deepEqual(
      patch.employees?.(roster).map((e) => e.status),
      ["working", "idle"],
    );
  });

  it("idles an employee whose run ended", () => {
    const ended: ActivityEvent = {
      ...stamp,
      ...inRun,
      kind: "run.end",
      payload: { costUsd: 0, outcome: { kind: "done" }, settled: "done", summary: "" },
    };

    const { patch } = reduceActivity(held, ended);
    assert.deepEqual(
      patch.employees?.([working]).map((e) => e.status),
      ["idle"],
    );
  });

  it("asks again whether any CLI is signed in once a run found its runner signed out", () => {
    const refused = endedOn({ error: "Failed to authenticate", kind: "signedOut" });
    assert.equal(reduceActivity(held, refused).recheckAuth, true);
    assert.equal(
      reduceActivity(held, endedOn({ error: "boom", kind: "failed" })).recheckAuth,
      false,
    );
  });

  it("keeps working someone handed more work mid-run", () => {
    const queued: ActivityEvent = {
      ...stamp,
      employeeId: "priya",
      kind: "status",
      message: "queued",
      taskId: "t2",
    };

    assert.equal(reduceActivity(held, queued).patch.employees, undefined);
  });

  it("walks a hire in only after the roster is fresh", () => {
    const hired: ActivityEvent = {
      ...stamp,
      employeeId: "sam",
      kind: "org.hired",
      payload: { by: "mae", name: "Sam", title: "Engineer" },
    };

    const step = reduceActivity(held, hired);
    assert.equal(refetches(step, orpc.employees.list.queryKey()), true);
    assert.deepEqual(step.roster, { employeeId: "sam", hired: true });
  });

  it("keeps the feed to its last three hundred", () => {
    const full = Array.from({ length: 300 }, (_, id) => ({
      ...inRun,
      createdAt: 0,
      id,
      kind: "run.start" as const,
    }));

    const { heard } = reduceActivity(
      { ...held, activity: full },
      { ...stamp, ...inRun, id: 999, kind: "run.start" },
    );

    assert.equal(heard.activity.length, 300);
    assert.equal(heard.activity.at(-1)?.id, 999);
    assert.equal(heard.activity[0]?.id, 1);
  });

  it("keeps the team's lines in the feed while tool calls churn the ring", () => {
    const line: ActivityEvent = {
      ...stamp,
      employeeId: null,
      kind: "chat",
      message: "ship it",
      payload: { from: { kind: "founder" }, line: 7, to: null },
    };

    const posted = reduceActivity(held, line).heard;
    let { activity } = posted;
    const feed = posted.feed ?? [];

    for (let id = 2; id <= 301; id += 1) {
      const call: ActivityEvent = {
        ...inRun,
        createdAt: 0,
        id,
        kind: "tool_call",
        message: "Read",
        payload: {},
      };

      const { heard } = reduceActivity({ ...held, activity, feed }, call);
      assert.equal(heard.feed, undefined);
      ({ activity } = heard);
    }

    assert.ok(!activity.map((e) => e.id).includes(line.id));
    assert.deepEqual(feed, [
      { createdAt: 0, from: { kind: "founder" }, id: 7, kind: "room", text: "ship it" },
    ]);
  });

  it("shows the room a window opened on, beside the news it hears live, each line once", () => {
    const news = { ...shipped(1), createdAt: 20 };
    const heard = reduceActivity(held, news).heard.feed ?? [];

    const opened = joinFeed(
      heard,
      roomLines([roomLine(3, 10, "before"), roomLine(4, 30, "after")]),
    );

    const echoed: ActivityEvent = {
      createdAt: 31,
      employeeId: null,
      id: 2,
      kind: "chat",
      message: "after",
      payload: { from: { kind: "founder" }, line: 4, to: null },
    };

    const feed = reduceActivity({ ...held, feed: opened }, echoed).heard.feed ?? [];
    assert.deepEqual(feed.map(feedKey), ["room 3", "news 1", "room 4"]);
  });

  it("keeps the feed to its last thirty lines", () => {
    const full = {
      ...held,
      feed: Array.from({ length: 30 }, (_, id) => ({ event: shipped(id), kind: "news" as const })),
    };

    const feed = reduceActivity(full, shipped(30)).heard.feed ?? [];
    assert.equal(feed.length, 30);
    assert.deepEqual(
      feed.map((line) => (line.kind === "news" ? line.event.id : null)),
      Array.from({ length: 30 }, (_, i) => i + 1),
    );
  });
});
