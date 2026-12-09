import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActivityEvent } from "@repo/domain/activity";
import type { BlockedAsk, Company } from "@repo/domain/domain";
import { alertOf, askLine, noteOf } from "./founder-alerts.ts";

const company = (standingSignOffs: Company["standingSignOffs"]) =>
  ({
    autopilot: true,
    budget: { mode: "infinite" },
    businessType: "software",
    createdAt: 0,
    founderName: "Kai",
    founderSpriteSeed: "s",
    id: "acme",
    leaderId: null,
    maxAgents: 4,
    mission: null,
    name: "Acme",
    revenueUsd: null,
    ships: 0,
    spentUsd: 0,
    standingSignOffs,
    users: null,
    workspaceDir: "/tmp/acme",
  }) satisfies Company;

const nameOf = (id: string) => (id === "priya" ? "Priya" : null);

const deploy = {
  command: "deploy acme to production",
  rule: "deploy",
  type: "approval",
} satisfies BlockedAsk;

const lookup = (standingSignOffs: Company["standingSignOffs"], waiting: BlockedAsk | null) => ({
  company: company(standingSignOffs),
  nameOf,
  waitingOn: (taskId: string) => (taskId === "t1" ? waiting : null),
});

const endedOn = (settled: "blocked" | "done") =>
  ({
    createdAt: 1,
    employeeId: "priya",
    id: 1,
    kind: "run.end",
    payload: { costUsd: 0, outcome: { kind: "done" }, settled, summary: "" },
    runId: "r1",
    taskId: "t1",
  }) satisfies ActivityEvent;

describe("what a closed window tells the founder", () => {
  it("names each kind of ask by what it needs", () => {
    assert.equal(
      askLine({ question: "Which domain?", type: "question" }, "Priya"),
      "Priya asks: Which domain?",
    );
    assert.equal(
      askLine(
        { action: "Post the launch thread", draft: null, instructions: "", type: "action" },
        "Priya",
      ),
      "Priya needs you to: Post the launch thread",
    );
    assert.equal(
      askLine(
        { integration: "stripe", productId: null, reason: "to charge", type: "integration" },
        "Priya",
      ),
      "Priya needs Stripe connected",
    );
    assert.equal(
      askLine({ command: "deploy acme", rule: "deploy", type: "approval" }, "Priya"),
      "Sign off: deploy acme",
    );
  });

  it("cuts a long line to one", () => {
    const line = askLine({ question: `Which\n${"x".repeat(200)}`, type: "question" }, "Priya");
    assert.equal(line.length, 80);
    assert.ok(!line.includes("\n"));
    assert.equal(line.endsWith("…"), true);
  });

  it("asks for a sign-off once its run ends on it, unless the founder gave it in advance", () => {
    assert.equal(
      alertOf(endedOn("blocked"), lookup([], deploy)),
      "Sign off: deploy acme to production",
    );
    assert.equal(
      alertOf(endedOn("blocked"), lookup(["payments"], deploy)),
      "Sign off: deploy acme to production",
    );
    assert.equal(alertOf(endedOn("blocked"), lookup(["deploy"], deploy)), null);
    assert.equal(alertOf(endedOn("blocked"), lookup([], null)), null);
    assert.equal(alertOf(endedOn("done"), lookup([], deploy)), null);
  });

  it("says nothing while the run that asked is still going", () => {
    assert.equal(
      alertOf(
        {
          createdAt: 1,
          employeeId: "priya",
          id: 6,
          kind: "run.ask",
          payload: { ask: deploy },
          runId: "r1",
          taskId: "t1",
        },
        lookup([], deploy),
      ),
      null,
    );
  });

  it("tells of an open order card, a spent budget and a verdict, and nothing routine", () => {
    const card = { createdAt: 1, id: 2, kind: "order.card", message: "Paid orders wait" } as const;
    assert.equal(
      alertOf({ ...card, payload: { open: true, taskId: "t2" } }, lookup([], null)),
      "Order card: Paid orders wait",
    );
    assert.equal(
      alertOf({ ...card, payload: { open: false, taskId: "t2" } }, lookup([], null)),
      null,
    );
    assert.match(
      alertOf(
        {
          createdAt: 1,
          id: 3,
          kind: "budget.exhausted",
          payload: { budget: { capUsd: 5, mode: "capped" }, spentUsd: 5 },
        },
        lookup([], null),
      ) ?? "",
      /^Out of budget/u,
    );
    assert.equal(
      alertOf(
        {
          createdAt: 1,
          id: 4,
          kind: "bet.changed",
          message: "Launch post",
          payload: { betId: "b1", state: { closedAt: 1, kind: "won", moved: 3 } },
        },
        lookup([], null),
      ),
      "Bet won: Launch post",
    );
    assert.equal(
      alertOf(
        {
          createdAt: 1,
          employeeId: "priya",
          id: 5,
          kind: "status",
          message: "running",
          taskId: "t1",
        },
        lookup([], null),
      ),
      null,
    );
  });

  it("posts a burst as one notification", () => {
    assert.deepEqual(noteOf(["Sign off: deploy acme"]), {
      body: "Sign off: deploy acme — open IdleBiz to see it.",
      title: "IdleBiz needs you",
    });
    assert.deepEqual(noteOf(["a", "b", "c", "d"]), {
      body: "a\nb\nc",
      title: "4 things need you in IdleBiz",
    });
  });
});
