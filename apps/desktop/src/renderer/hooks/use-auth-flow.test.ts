import assert from "node:assert/strict";
import { it } from "node:test";
import type { AuthFlowEvent } from "@repo/domain/domain";
import { nextAttempt, withStart } from "./use-auth-flow.ts";
import type { Attempt } from "./use-auth-flow.ts";

const replay = (events: AuthFlowEvent[]) => {
  let attempt: Attempt = { lines: [], phase: "logging-in" };

  for (const e of events) {
    attempt = nextAttempt(attempt, e);
  }

  return attempt;
};

it("keeps a signed-out runner's terminal command when another runner makes the sign-in done", () => {
  const instruction = "Couldn't finish automatically. In a terminal, run: codex login";

  const auth = replay([
    { message: "Signing in to Codex — your browser will open…", type: "progress" },
    { message: instruction, type: "progress" },
    { message: "Workforce ready: Claude Code.", type: "progress" },
    { type: "done" },
  ]);

  assert.deepEqual(auth, {
    lines: [
      "Signing in to Codex — your browser will open…",
      instruction,
      "Workforce ready: Claude Code.",
    ],
    phase: "signed-in",
  });
});

it("keeps the last four lines of a long attempt", () => {
  const auth = replay(
    ["a", "b", "c", "d", "e"].map(
      (message) => ({ message, type: "progress" }) satisfies AuthFlowEvent,
    ),
  );

  assert.deepEqual(auth, { lines: ["b", "c", "d", "e"], phase: "logging-in" });
});

it("fails a login whose start main refused, before any event could say so", () => {
  const started: Attempt = { lines: [], phase: "logging-in" };
  assert.deepEqual(withStart(started, { kind: "failed", message: "main is gone" }), {
    lines: ["Hmm — main is gone"],
    phase: "login-failed",
  });
  assert.equal(withStart(started, { kind: "sending" }), started);
  const heard = nextAttempt(started, { message: "Signing in…", type: "progress" });
  assert.equal(withStart(heard, { kind: "failed", message: "late" }), heard);
});

it("starts a login over, without the last attempt's lines", () => {
  const failed = replay([{ message: "denied", type: "error" }]);
  assert.equal(failed.phase, "login-failed");
  assert.deepEqual(nextAttempt(failed, { type: "start" }), { lines: [], phase: "logging-in" });
});
