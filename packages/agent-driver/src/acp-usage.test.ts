import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { priceRun } from "./pricing.ts";
import { runAcpTurn } from "./acp-session.ts";
import { usageMeter } from "./acp-usage.ts";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

let cwd = "";

beforeEach(() => {
  cwd = mkdtempSync(path.join(tmpdir(), "idlebiz-usage-"));
});

afterEach(() => {
  rmSync(cwd, { force: true, recursive: true });
});

const used = (tokens: number) =>
  ({
    sessionUpdate: "usage_update",
    size: 400_000,
    used: tokens,
  }) satisfies Extract<SessionUpdate, { sessionUpdate: "usage_update" }>;

const meteredTurn = (perRequest: boolean) => {
  const meter = usageMeter(perRequest);
  meter.onUpdate(used(90_000));
  meter.startPrompt();

  for (const tokens of [1000, 2000, 2000, 3000]) {
    meter.onUpdate(used(tokens));
  }

  meter.onResponse({
    cachedReadTokens: 1500,
    inputTokens: 900,
    outputTokens: 600,
    totalTokens: 3000,
  });

  return meter.total();
};

describe("a turn's token usage", () => {
  it("counts no update a resume replays before the prompt", () => {
    const meter = usageMeter(true);
    meter.onUpdate(used(90_000));
    meter.startPrompt();
    meter.onUpdate(used(1000));
    assert.equal(meter.total().inputTokens, 1000);
  });

  it("counts a request the agent re-sends unchanged once", () => {
    const meter = usageMeter(true);
    meter.startPrompt();
    meter.onUpdate(used(2000));
    meter.onUpdate(used(2000));
    assert.equal(meter.total().inputTokens, 2000);
  });

  it("counts every model request of the turn when the agent reports only the last", () => {
    assert.deepEqual(meteredTurn(true), {
      cachedTokens: 3000,
      costUsd: 0,
      inputTokens: 1800,
      outputTokens: 1200,
    });
  });

  it("is the response's own when the agent's updates are not per request", () => {
    assert.deepEqual(meteredTurn(false), {
      cachedTokens: 1500,
      costUsd: 0,
      inputTokens: 900,
      outputTokens: 600,
    });
  });

  it("keeps the largest running cost the agent reports, past its answer", () => {
    const meter = usageMeter(false);
    meter.startPrompt();
    meter.onUpdate({ ...used(1000), cost: { amount: 0.5, currency: "USD" } });
    meter.onUpdate({ ...used(2000), cost: { amount: 0.25, currency: "USD" } });
    meter.onResponse({ inputTokens: 900, outputTokens: 600, totalTokens: 1500 });
    assert.equal(meter.total().costUsd, 0.5);
  });
});

const codexLikeAgent = `
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const used = (sessionId, tokens) =>
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "usage_update", size: 400000, used: tokens } } });
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { agentCapabilities: { sessionCapabilities: { resume: {} } }, protocolVersion: 1 } });
  if (method === "session/resume") {
    used(params.sessionId, 90000);
    send({ id, result: {} });
  }
  if (method === "session/set_mode") send({ id, result: {} });
  if (method === "session/prompt") {
    for (const tokens of [1000, 2000, 2000, 3000]) used(params.sessionId, tokens);
    const usage = { cachedReadTokens: 1500, inputTokens: 900, outputTokens: 600, totalTokens: 3000 };
    send({ id, result: { stopReason: "end_turn", usage } });
  }
});
`;

describe("a resumed turn the agent answered", () => {
  it("bills the prompt's requests at the answer's split, not the resume's replay", async () => {
    const result = await runAcpTurn({
      agent: {
        command: [process.execPath, "-e", codexLikeAgent],
        env: {},
        sessionMode: () => "default",
        usagePerRequest: true,
      },
      cwd,
      idleTimeoutMs: 0,
      maxSessionMs: 0,
      onEvent: () => {},
      onPermission: () => Promise.resolve({ allow: true }),
      prompt: () => "work",
      resumeSessionId: "stored",
      teardownGraceMs: 100,
    });

    assert.partialDeepStrictEqual(result, { end: { kind: "completed" }, resumed: true });
    assert.deepEqual(result.usage, meteredTurn(true));
  });
});

const cutOffAgent = `
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { agentCapabilities: {}, protocolVersion: 1 } });
  if (method === "session/new") send({ id, result: { sessionId: "s" } });
  if (method === "session/set_mode") send({ id, result: {} });
  if (method === "session/prompt") {
    for (const used of [100000, 200000, 300000]) {
      send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "usage_update", size: 400000, used } } });
    }
  }
});
`;

const cutOff = (usagePerRequest?: true) =>
  runAcpTurn({
    agent: {
      command: [process.execPath, "-e", cutOffAgent],
      env: {},
      sessionMode: () => "default",
      usagePerRequest,
    },
    cwd,
    idleTimeoutMs: 0,
    maxSessionMs: 500,
    onEvent: () => {},
    onPermission: () => Promise.resolve({ allow: true }),
    prompt: () => "work",
    teardownGraceMs: 100,
  });

describe("a turn cut off before the agent answered", () => {
  it("bills every request the agent reported", async () => {
    const { end, usage } = await cutOff(true);
    assert.equal(end.kind, "failed");
    assert.deepEqual(usage, { cachedTokens: 0, costUsd: 0, inputTokens: 600_000, outputTokens: 0 });
    assert.ok(priceRun("codex", usage) > 0);
  });

  it("bills at least the largest context the agent reported when its updates are not per request", async () => {
    const { end, usage } = await cutOff();
    assert.equal(end.kind, "failed");
    assert.deepEqual(usage, { cachedTokens: 0, costUsd: 0, inputTokens: 300_000, outputTokens: 0 });
  });
});

describe("priceRun", () => {
  it("prices tokens per million at the runner's rates when its CLI reports no cost", () => {
    const usage = {
      cachedTokens: 1_000_000,
      costUsd: 0,
      inputTokens: 2_000_000,
      outputTokens: 500_000,
    };

    assert.ok(Math.abs(priceRun("codex", usage) - (0.125 + 2.5 + 5)) < 0.005);
  });

  it("takes the cost the CLI reported", () => {
    const usage = { cachedTokens: 0, costUsd: 0.42, inputTokens: 2_000_000, outputTokens: 0 };

    assert.equal(priceRun("claude", usage), 0.42);
  });

  it("charges nothing for a turn that read and wrote nothing", () => {
    const usage = { cachedTokens: 1_000_000, costUsd: 0, inputTokens: 0, outputTokens: 0 };

    assert.equal(priceRun("codex", usage), 0);
  });
});
