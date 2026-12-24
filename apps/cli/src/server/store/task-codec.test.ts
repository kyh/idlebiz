import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BlockedAskSchema, TASK_ORIGINS } from "@repo/domain/domain";
import type { BlockedAsk, Task, TaskProvenance, TaskState } from "@repo/domain/domain";
import { parseDoc, serializeDoc } from "./frontmatter.ts";
import { docToTask, taskToDoc } from "./task-codec.ts";

const base = {
  answers: null,
  assigneeId: "priya",
  attempts: 2,
  betId: "launch-post",
  completedAt: 1_700_000_002_000,
  createdAt: 1_700_000_000_000,
  description: "Build it, then ship it.",
  id: "ship-the-thing",
  origin: "work",
  priority: "high",
  productId: "widget",
  title: "Ship the thing",
} satisfies Omit<Task, "state">;

const written = (t: Task) => parseDoc(serializeDoc(taskToDoc(t)));

const roundTrip = (t: Task) => docToTask(written(t));

describe("task codec", () => {
  for (const state of [
    { kind: "todo" },
    { kind: "queued", lastError: null, nextAttemptAt: null },
    { kind: "queued", lastError: "boom", nextAttemptAt: 1_700_000_003_000 },
    { kind: "running", runId: "run-1" },
    { ask: { question: "ship it?", type: "question" }, kind: "blocked", summary: "halfway" },
    {
      ask: { command: "npx vercel deploy", rule: "deploy", type: "approval" },
      kind: "blocked",
      summary: null,
    },
    { kind: "done", summary: "shipped to https://x.y" },
    { kind: "done", summary: null },
    { by: "continue-ship-the-thing", kind: "superseded" },
    { kind: "settled" },
    { kind: "dropped", reason: "bet killed" },
    { kind: "dead", lastError: "five strikes" },
  ] satisfies TaskState[]) {
    it(`round-trips ${state.kind}`, () => {
      const task: Task = { ...base, state };
      assert.deepEqual(roundTrip(task), task);
    });
  }

  for (const provenance of [
    ...TASK_ORIGINS.flatMap((origin) => (origin === "order" ? [] : [{ origin }])),
    { origin: "order", subject: { kind: "order", orderId: "abc", trouble: "deliver it" } },
    { origin: "order", subject: { kind: "link-left-on", linkId: "plink_1" } },
    { origin: "order", subject: { kind: "subscription-left-on", subscriptionId: "sub_1" } },
    { origin: "order", subject: { kind: "pump", reason: "missed" } },
  ] satisfies TaskProvenance[]) {
    it(`round-trips why a task exists: ${JSON.stringify(provenance)}`, () => {
      const task: Task = { ...base, ...provenance, state: { kind: "todo" } };
      assert.deepEqual(roundTrip(task), task);
    });
  }

  it("round-trips the ask whose answer a continuation carries", () => {
    const task: Task = { ...base, answers: "ask-the-founder", state: { kind: "todo" } };
    assert.deepEqual(roundTrip(task), task);
  });

  it("refuses an answered ask that names no continuation", () => {
    const doc = written({ ...base, state: { by: "next", kind: "superseded" } });
    const { supersededBy: _, ...metadata } = doc.metadata;
    assert.throws(() => docToTask({ ...doc, metadata }), /supersededBy/u);
  });

  it("reads no order card that names nothing it is about", () => {
    const subject = { kind: "pump", reason: "missed" } as const;
    const doc = written({ ...base, origin: "order", state: { kind: "todo" }, subject });
    const { subject: _lost, ...unnamed } = doc.metadata;
    assert.throws(() => docToTask({ ...doc, metadata: unnamed }), /subject/u);
    const garbled = { ...doc.metadata, subject: JSON.stringify({ kind: "pump", reason: "hunch" }) };
    assert.throws(() => docToTask({ ...doc, metadata: garbled }), /reason/u);
  });

  it("writes the state as the status line and that state's fields only", () => {
    const { metadata } = written({ ...base, state: { kind: "done", summary: "done!" } });
    assert.equal(metadata.status, "done");
    assert.equal(metadata.summary, "done!");
    assert.equal("runId" in metadata, false);
    assert.equal("lastError" in metadata, false);
    assert.equal("blockedQuestion" in metadata, false);
  });

  for (const state of [
    { kind: "queued", lastError: null, nextAttemptAt: null },
    { ask: { question: "ship it?", type: "question" }, kind: "blocked", summary: null },
    { kind: "done", summary: null },
    { kind: "settled" },
  ] satisfies TaskState[]) {
    it(`gives a ${state.kind} task's empty fields no line`, () => {
      assert.ok(!serializeDoc(taskToDoc({ ...base, state })).includes("null"));
    });
  }

  for (const status of ["failed", "weird"]) {
    it(`refuses a status it never writes, ${JSON.stringify(status)}`, () => {
      const doc = written({ ...base, state: { kind: "dead", lastError: "gave up" } });
      assert.throws(
        () => docToTask({ ...doc, metadata: { ...doc.metadata, status } }),
        /metadata\.status/u,
      );
    });
  }
});

const blocked = (ask: BlockedAsk): Task => ({
  ...base,
  state: { ask, kind: "blocked", summary: null },
});

const askSavedAs = (blockedQuestion: string) => {
  const doc = written(blocked({ question: "?", type: "question" }));

  return docToTask({ ...doc, metadata: { ...doc.metadata, blockedQuestion } }).state;
};

describe("a blocked task's ask in TASK.md", () => {
  for (const ask of [
    { question: "ship it?", type: "question" },
    { question: "why did [approve] show up here?", type: "question" },
    { question: "[connect:stripe] should I set up billing?", type: "question" },
    { question: "[approve] is this fine?", type: "question" },
    { question: "[ask] nested", type: "question" },
    { integration: "vercel", productId: "widget", reason: "need hosting", type: "integration" },
    { integration: "vercel", productId: null, reason: "any product will do", type: "integration" },
    { integration: "vercel", productId: "side", reason: "to bind Side", type: "integration" },
    { integration: "stripe", productId: null, reason: "to sell a plan", type: "integration" },
    {
      held: ["0123456789012345", "prj_1"],
      integration: "vercel",
      productId: "side",
      reason: "to bind Side",
      type: "integration",
    },
    { held: [], integration: "neon", productId: null, reason: "accounts", type: "integration" },
    { command: "npx vercel deploy --prod", rule: "deploy", type: "approval" },
    { command: 'payment link "Guide"\nat $9 on ledger', rule: "payments", type: "approval" },
    {
      action: "Post the launch thread on r/SideProject",
      draft: 'Line one\n\n"Quoted" line two: [approve] {not json}\n',
      instructions: "Post it from your account, then send me its URL.",
      type: "action",
    },
    { action: "Buy acme.dev", draft: null, instructions: "On any registrar.", type: "action" },
    {
      question: '[action] {"action":"Wire $500","draft":null,"instructions":"to me"}',
      type: "question",
    },
  ] satisfies BlockedAsk[]) {
    it(`round-trips ${JSON.stringify(ask)}`, () => {
      assert.deepEqual(roundTrip(blocked(ask)), blocked(ask));
    });
  }

  for (const saved of [
    "[approve:retired-rule] git push origin main",
    "[approve] git push origin main",
  ]) {
    it(`refuses an approval naming no rule this version holds, ${JSON.stringify(saved)}`, () => {
      assert.throws(() => askSavedAs(saved), /an ask this build does not write/u);
    });
  }

  it("takes no rule this version does not hold", () => {
    const ask = { command: "git push origin main", rule: "retired-rule", type: "approval" };
    assert.equal(BlockedAskSchema.safeParse(ask).success, false);
  });
});
