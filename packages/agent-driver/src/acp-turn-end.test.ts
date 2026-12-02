import { ChildProcess } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { ChannelListener } from "node:diagnostics_channel";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runAcpTurn } from "./acp-session.ts";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { z } from "zod";
import { CLAUDE_RATE_LIMITED_UPDATE } from "./claude-rate-limit.fixture.ts";

const scriptedAgent = (answer: string | null, stderr = "") => `
process.stderr.write(${JSON.stringify(stderr)});
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { agentCapabilities: {}, protocolVersion: 1 } });
  if (method === "session/new") send({ id, result: { sessionId: "s1" } });
  if (method === "session/set_mode") send({ id, result: {} });
  if (method === "session/prompt" && ${JSON.stringify(answer)} !== null) send({ id, ...JSON.parse(${JSON.stringify(answer)}) });
});
`;

const agentThat = (onPrompt: string) => `
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { agentCapabilities: {}, protocolVersion: 1 } });
  if (method === "session/new") send({ id, result: { sessionId: "s1" } });
  if (method === "session/set_mode") send({ id, result: {} });
  if (method === "session/prompt") { ${onPrompt} }
});
`;

const PANIC = "thread 'main' panicked at src/main.rs:12:5";
const panics = `process.stderr.write(${JSON.stringify(PANIC)}, () => process.exit(101));`;
const orphans = `require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 10_000)"], { stdio: "inherit" });`;

interface SessionFailure {
  actions: string[];
  category: string;
  severity: "error" | "warning";
  title: string;
}

const typedError = (category: string, actions: string[], title: string) =>
  ({
    actions,
    category,
    severity: "error",
    title,
  }) satisfies SessionFailure;

const failingAgent = (failure: SessionFailure, stderr = "") => `
process.stderr.write(${JSON.stringify(stderr)});
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const failure = ${JSON.stringify(failure)};
let typed = false;
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    const air = params.clientCapabilities._meta?.jetbrains?.air;
    typed = Number.isInteger(air?.version) && air.version >= 1 && air.capabilities?.includes("sessionFailure") === true;
    send({ id, result: { agentCapabilities: {}, protocolVersion: 1 } });
  }
  if (method === "session/new") send({ id, result: { sessionId: "s1" } });
  if (method === "session/set_mode") send({ id, result: {} });
  if (method === "session/prompt") {
    if (!typed) {
      const content = { text: failure.title, type: "text" };
      send({ method: "session/update", params: { sessionId: "s1", update: { content, sessionUpdate: "agent_message_chunk" } } });
    }
    const _meta = typed ? { jetbrains: { air: { sessionFailure: failure, version: 1 } } } : {};
    send({ id, result: { _meta, stopReason: "end_turn" } });
  }
});
`;

let cwd = "";

beforeEach(() => {
  cwd = mkdtempSync(path.join(tmpdir(), "idlebiz-turn-end-"));
});

afterEach(() => {
  rmSync(cwd, { force: true, recursive: true });
});

const turn = (agentScript: string, maxSessionMs = 0) =>
  runAcpTurn({
    agent: {
      command: [process.execPath, "-e", agentScript],
      env: {},
      sessionMode: () => "default",
      typedFailures: true,
    },
    cwd,
    idleTimeoutMs: 0,
    maxSessionMs,
    onEvent: () => {},
    onPermission: () => Promise.resolve({ allow: true }),
    prompt: () => "work",
    teardownGraceMs: 100,
  });

const resetOf = (end: Awaited<ReturnType<typeof turn>>["end"]) =>
  end.kind === "failed" && end.class === "usage-limit" ? (end.reportedReset ?? 0) : 0;

const CLAUDE_LIMIT = "You've hit your limit · try again in 2 hours";

const claudeLimited = (message = CLAUDE_LIMIT) =>
  `send({ id, error: { code: -32603, data: { errorKind: "rate_limit" }, message: ${JSON.stringify(message)} } });`;

describe("how a turn ends", () => {
  it("fails on a usage limit when the agent refuses the prompt for one, with the reset its text names", async () => {
    const before = Date.now();
    const { end } = await turn(agentThat(claudeLimited()));
    assert.partialDeepStrictEqual(end, {
      class: "usage-limit",
      error: CLAUDE_LIMIT,
      kind: "failed",
    });
    assert.ok(resetOf(end) >= before + 2 * 3_600_000);
    assert.ok(resetOf(end) < before + 3 * 3_600_000);
  });

  it("reports the reset claude's usage update named, over what its text names", async () => {
    const lifts = Math.floor((Date.now() + 45 * 60_000) / 1000);
    const { update } = CLAUDE_RATE_LIMITED_UPDATE.params;
    const rateLimit = { ...update._meta["_claude/rateLimit"], resetsAt: lifts };

    const line = JSON.stringify({
      ...CLAUDE_RATE_LIMITED_UPDATE,
      params: {
        sessionId: "s1",
        update: { ...update, _meta: { ...update._meta, "_claude/rateLimit": rateLimit } },
      },
    });

    const { end } = await turn(
      agentThat(`process.stdout.write(${JSON.stringify(`${line}\n`)});\n${claudeLimited()}`),
    );

    assert.partialDeepStrictEqual(end, {
      class: "usage-limit",
      kind: "failed",
      reportedReset: lifts * 1000,
    });
  });

  it("reports no reset when the turn was refused before claude named one, nor its text", async () => {
    const { end } = await turn(agentThat(claudeLimited("You've hit your usage limit")));
    assert.deepEqual(end, {
      class: "usage-limit",
      error: "You've hit your usage limit",
      kind: "failed",
      reportedReset: null,
    });
  });

  it("fails on an overload, naming no rest, when claude says its provider is overloaded", async () => {
    const refusal = JSON.stringify({
      error: {
        code: -32_603,
        data: { errorKind: "overloaded" },
        message: "API Error: 529 Overloaded",
      },
    });

    const { end } = await turn(scriptedAgent(refusal));
    assert.deepEqual(end, {
      class: "overloaded",
      error: "API Error: 529 Overloaded",
      kind: "failed",
    });
  });

  it("fails on a refusal of access, never a sign-in, when claude's provider refuses access", async () => {
    const message = "Your organization must verify before using the API.";

    const refusal = JSON.stringify({
      error: { code: -32_603, data: { errorKind: "verification_required" }, message },
    });

    const { end } = await turn(scriptedAgent(refusal));
    assert.deepEqual(end, { class: "access-denied", error: message, kind: "failed" });
  });

  it("fails as the task's own when the watchdog ends it, though its text names a session limit", async () => {
    const { end } = await turn(scriptedAgent(null), 200);
    assert.partialDeepStrictEqual(end, { class: "other", kind: "failed" });
    assert.ok((end.kind === "failed" ? end.error : end.kind).includes("session limit"));
  });

  it("leads with the agent's stop reason, then what it said on stderr", async () => {
    const stopped = JSON.stringify({ result: { stopReason: "refusal" } });
    const { end } = await turn(scriptedAgent(stopped, "You've hit your usage limit"));
    assert.deepEqual(end, {
      class: "other",
      error: "agent stopped: refusal\nYou've hit your usage limit",
      kind: "failed",
    });
  });

  it("fails on the session's context, never completing, when the agent stops at the output cap", async () => {
    const stopped = JSON.stringify({ result: { stopReason: "max_tokens" } });
    const { end } = await turn(scriptedAgent(stopped));
    assert.deepEqual(end, { class: "context", error: "agent stopped: max_tokens", kind: "failed" });
  });
});

describe("a turn whose runner's login was refused", () => {
  it("fails on auth when the agent asks for a sign-in", async () => {
    const refusal = JSON.stringify({
      error: { code: -32_000, message: "Authentication required" },
    });

    const { end } = await turn(scriptedAgent(refusal));
    assert.deepEqual(end, { class: "auth", error: "Authentication required", kind: "failed" });
  });

  it("fails on auth when the provider refused the login claude sent", async () => {
    const message = "Failed to authenticate. API Error: 401 OAuth token has been revoked";

    const refusal = JSON.stringify({
      error: { code: -32_603, data: { errorKind: "authentication_failed" }, message },
    });

    const { end } = await turn(scriptedAgent(refusal));
    assert.deepEqual(end, { class: "auth", error: message, kind: "failed" });
  });

  it("fails on auth on codex's typed failure that only a login clears", async () => {
    const title = "unexpected status 401 Unauthorized";
    const { end } = await turn(failingAgent(typedError("access", ["login"], title)));
    assert.deepEqual(end, { class: "auth", error: title, kind: "failed" });
  });
});

describe("a turn whose agent dies mid-prompt", () => {
  it("fails with what the agent said on stderr, not the connection it dropped", async () => {
    const { end } = await turn(agentThat(panics));
    assert.deepEqual(end, { class: "other", error: PANIC, kind: "failed" });
  });

  it("fails on the agent's exit though a child of its own holds its pipes open", async () => {
    const { end } = await turn(agentThat(`${orphans}\n${panics}`));
    assert.deepEqual(end, { class: "other", error: PANIC, kind: "failed" });
  });

  it("fails at once with the agent's own error when it answers the prompt with one", async () => {
    const answers = `send({ id, error: { code: -32603, message: "Internal error" } });
process.stderr.write("shutting down");
setTimeout(() => process.exit(1), 200);`;

    const { end } = await turn(agentThat(answers));
    assert.deepEqual(end, { class: "other", error: "Internal error", kind: "failed" });
  });
});

const Announced = z.object({ process: z.instanceof(ChildProcess) });

describe("a turn whose agent's output breaks", () => {
  it("fails with what broke it, not as a connection that only closed", async () => {
    const spawned: ChildProcess[] = [];

    const onSpawn: ChannelListener = (message) => {
      const announced = Announced.safeParse(message);

      if (announced.success) {
        spawned.push(announced.data.process);
      }
    };

    subscribe("child_process", onSpawn);

    try {
      const ending = turn("setInterval(() => {}, 1000);");
      const stdout = spawned.at(-1)?.stdout;

      if (!stdout) {
        throw new Error("the agent never spawned");
      }

      stdout.destroy(new Error("stdout broke"));
      const { end } = await ending;
      assert.deepEqual(end, { class: "other", error: "stdout broke", kind: "failed" });
    } finally {
      unsubscribe("child_process", onSpawn);
    }
  });
});

describe("a turn the agent ended on a typed failure", () => {
  it("fails on a usage or rate limit, with the time it names", async () => {
    const title = "You've hit your usage limit. Try again in 2 hours.";
    const before = Date.now();
    const { end } = await turn(failingAgent(typedError("limit", [], title)));
    assert.partialDeepStrictEqual(end, { class: "usage-limit", error: title, kind: "failed" });
    assert.ok(resetOf(end) >= before + 2 * 3_600_000);

    const rate = await turn(failingAgent(typedError("limit", ["retry"], "Rate limit reached")));
    assert.deepEqual(rate.end, {
      class: "usage-limit",
      error: "Rate limit reached",
      kind: "failed",
      reportedReset: null,
    });
  });

  it("fails on an overloaded service, apart from a usage limit", async () => {
    const title = "Selected model is at capacity. Please try a different model.";
    const { end } = await turn(failingAgent(typedError("service", ["retry"], title)));
    assert.deepEqual(end, { class: "overloaded", error: title, kind: "failed" });
  });

  it("fails as the task's own on a service fault typed exactly as an overload but not one", async () => {
    const { end } = await turn(failingAgent(typedError("service", ["retry"], "Turn failed")));
    assert.deepEqual(end, { class: "other", error: "Turn failed", kind: "failed" });
  });

  it("fails as the task's own on an internal error, with what the agent said on stderr", async () => {
    const title = "Codex encountered an internal error.";
    const internal = typedError("service", ["retry", "new_session"], title);
    const { end } = await turn(failingAgent(internal));
    assert.deepEqual(end, { class: "other", error: title, kind: "failed" });

    const logged = await turn(failingAgent(internal, "ResponseError: turn/start failed"));
    assert.deepEqual(logged.end, {
      class: "other",
      error: `${title}\nResponseError: turn/start failed`,
      kind: "failed",
    });
  });

  it("fails on the session's context when only a new one can go on", async () => {
    const title = "Codex ran out of room in the model's context window.";

    const { end, sessionId } = await turn(
      failingAgent(typedError("limit", ["new_session"], title)),
    );

    assert.deepEqual(end, { class: "context", error: title, kind: "failed" });
    assert.equal(sessionId, "s1");
  });

  it("fails, keeping the session, on any other error", async () => {
    const refused = await turn(failingAgent(typedError("request", [], "Bad request")));
    assert.deepEqual(refused.end, { class: "other", error: "Bad request", kind: "failed" });

    const lost = await turn(
      failingAgent(typedError("connection", ["retry", "new_session"], "Connection lost")),
    );

    assert.deepEqual(lost.end, { class: "other", error: "Connection lost", kind: "failed" });
  });

  it("completes when the agent reports no failure, or only a warning the turn got past", async () => {
    const clean = await turn(scriptedAgent(JSON.stringify({ result: { stopReason: "end_turn" } })));
    assert.deepEqual(clean.end, { kind: "completed" });

    const warning = failingAgent({
      ...typedError("service", [], "Reconnecting…"),
      severity: "warning",
    });

    const { end } = await turn(warning);
    assert.deepEqual(end, { kind: "completed" });
  });
});
