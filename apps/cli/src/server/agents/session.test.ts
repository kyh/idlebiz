import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { runAcpTurn } from "@repo/agent-driver/acp-session";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { z } from "zod";
import { parseJson } from "@repo/domain/json";
import { RefusalError } from "../refusal.ts";
import { DEPLOY_TIMEOUT_MS } from "../tool-specs.ts";
import { SANDBOX } from "@repo/sandbox/fixture";
import { browserNamespace } from "@repo/sandbox/machine";
import type { Sandbox } from "@repo/sandbox/profile";
import { sandboxedCommand } from "@repo/sandbox/profile";
import { TEAM_NOTES_MAX_BYTES } from "./team-notes.ts";
import { SKILLS } from "../test-support/runs.ts";
import { freshSave } from "../test-support/save.ts";
import { acpAgentFor, codexSessionConfig, codexSessionEnv, permissionGate } from "./session.ts";
import { createRunnerPool } from "./runner-pool.ts";
import { restoreEnv, stubEnv } from "@repo/test-support/env";

const ClaudeMeta = z.object({
  claudeCode: z.object({
    options: z.object({
      plugins: z.array(z.object({ path: z.string(), type: z.string() })),
      settingSources: z.array(z.string()),
      settings: z.object({
        disableBundledSkills: z.boolean(),
        disableClaudeAiConnectors: z.boolean(),
        permissions: z.object({ deny: z.array(z.string()) }),
      }),
      strictMcpConfig: z.boolean(),
    }),
  }),
});

afterEach(restoreEnv);

const root = freshSave();

const SETUP = { skills: SKILLS, teamNotes: null, userSettings: {} };

describe("permissionGate", () => {
  for (const { allow, tool } of [
    { allow: true, tool: { command: "git push origin main", kind: "shell" } },
    { allow: true, tool: { kind: "edit" } },
    { allow: true, tool: { kind: "mcp", server: "gmail" } },
    { allow: false, tool: { kind: "sandbox" } },
  ] as const) {
    it(`runs what the runner's judge let through, but never widens codex's own sandbox: ${tool.kind}`, async () => {
      assert.deepEqual(await permissionGate(tool), { allow });
    });
  }
});

describe("acpAgentFor", () => {
  for (const [runner, adapter] of [
    ["claude", "claude-agent-acp"],
    ["codex", "codex-acp"],
  ] as const) {
    it(`starts a ${runner} session inside that runner's sandbox`, () => {
      const { command } = acpAgentFor(runner, SANDBOX, SETUP);
      assert.deepEqual(command.slice(0, -2), sandboxedCommand(SANDBOX, runner, []));
      const [node, script] = command.slice(-2);
      assert.equal(node, process.execPath);
      assert.ok(script?.includes(adapter));
    });
  }

  it("starts agent-browser's Chrome without a sandbox of its own, in the daemons of its runner and folders", () => {
    const codex = acpAgentFor("codex", SANDBOX, SETUP).env;
    const claude = acpAgentFor("claude", SANDBOX, SETUP).env;
    assert.equal(codex.AGENT_BROWSER_ARGS, "--no-sandbox");
    assert.equal(codex.AGENT_BROWSER_NAMESPACE, "idlebiz-x");
    assert.equal(claude.AGENT_BROWSER_NAMESPACE, "idlebiz-c");
    assert.notEqual(browserNamespace(root, "claude", []), browserNamespace(root, "codex", []));
    const workspace = path.join(root, "company/products/ledger/workspace");
    assert.notEqual(
      browserNamespace(root, "claude", [workspace]),
      browserNamespace(root, "claude", [path.join(root, "company/products/b/workspace")]),
    );
    assert.equal(codex.AGENT_BROWSER_SOCKET_DIR, path.join(homedir(), ".agent-browser"));
  });

  it("saves a screenshot named no path in the runs' temp folder, which a run writes", () => {
    assert.equal(
      acpAgentFor("claude", SANDBOX, SETUP).env.AGENT_BROWSER_SCREENSHOT_DIR,
      path.join(root, "cache", "tmp", "screenshots"),
    );
  });

  it("runs codex in the mode that sandboxes nothing itself", () => {
    assert.equal(acpAgentFor("codex", SANDBOX, SETUP).sessionMode({}), "agent-full-access");
  });

  it("runs claude in auto mode, but Manual behind a gateway its check cannot pass", () => {
    const { sessionMode } = acpAgentFor("claude", SANDBOX, SETUP);
    assert.equal(sessionMode({}), "auto");
    assert.equal(sessionMode({ ANTHROPIC_BASE_URL: "http://127.0.0.1:4000" }), "default");
  });

  it("loads none of the founder's MCP servers or claude.ai connectors into a claude session", () => {
    const { settings, strictMcpConfig } = ClaudeMeta.parse(
      acpAgentFor("claude", SANDBOX, SETUP).sessionMeta,
    ).claudeCode.options;

    assert.equal(settings.disableClaudeAiConnectors, true);
    assert.deepEqual(settings.permissions.deny, ["mcp__*", "EnterPlanMode", "ExitPlanMode"]);
    assert.equal(strictMcpConfig, true);
  });

  it("hands codex the founder's MCP servers, plugins and memories to turn off, and the notes a claude run reads", () => {
    const off = codexSessionConfig('[{"name":"gmail","enabled":true},{"name":"linear"}]');
    assert.deepEqual(parseJson(off.CODEX_CONFIG), {
      features: { apps: false, memories: false, plugins: false },
      mcp_servers: { gmail: { enabled: false }, linear: { enabled: false } },
      project_doc_fallback_filenames: [],
      project_doc_max_bytes: TEAM_NOTES_MAX_BYTES,
    });
    assert.partialDeepStrictEqual(acpAgentFor("codex", SANDBOX, SETUP, off).env, off);
  });

  it("starts no codex run whose MCP servers it could not list, and says why", async () => {
    assert.throws(() => codexSessionConfig("Error: unknown flag --json"), RefusalError);
    stubEnv("CODEX_BIN", path.join(root, "no-codex"));

    try {
      await assert.rejects(
        codexSessionEnv(SANDBOX),
        /could not list your codex MCP servers to keep them out of the run \(.+\)/u,
      );
    } finally {
      restoreEnv();
    }
  });

  it("lets a claude shell command run as long as a deploy may take to answer", () => {
    const { BASH_DEFAULT_TIMEOUT_MS: timeout } = acpAgentFor("claude", SANDBOX, SETUP).env;
    assert.ok(Number(timeout) > DEPLOY_TIMEOUT_MS);
  });

  it("loads IdleBiz's skills into a claude session, and no settings, skills or plugins of the founder's or claude's own", () => {
    const { readDirs, sessionMeta } = acpAgentFor("claude", SANDBOX, SETUP);
    const { plugins, settingSources, settings } = ClaudeMeta.parse(sessionMeta).claudeCode.options;
    assert.deepEqual(plugins, [{ path: path.join(SKILLS, ".agents"), type: "local" }]);
    assert.deepEqual(settingSources, []);
    assert.equal(settings.disableBundledSkills, true);
    assert.deepEqual(readDirs, []);
  });

  it("hands a codex session IdleBiz's skills to read, beside the run's own folders", () => {
    const { readDirs, sessionMeta } = acpAgentFor("codex", SANDBOX, SETUP);
    assert.deepEqual(readDirs, [SKILLS]);
    assert.equal(sessionMeta, undefined);
  });

  it("hands the team's notes to a claude session beside its system prompt, and none to codex, which reads them itself", () => {
    const setup = { ...SETUP, teamNotes: "# Team notes" };
    assert.partialDeepStrictEqual(acpAgentFor("claude", SANDBOX, setup).sessionMeta, {
      systemPrompt: { append: "# Team notes" },
    });
    assert.ok(
      !Object.hasOwn(acpAgentFor("claude", SANDBOX, SETUP).sessionMeta ?? {}, "systemPrompt"),
    );
    assert.equal(acpAgentFor("codex", SANDBOX, setup).sessionMeta, undefined);
  });

  it("signs a claude session in, and picks its model, as the founder's settings did", () => {
    const userSettings = { apiKeyHelper: "~/bin/anthropic-key", model: "haiku" };

    const agent = acpAgentFor(
      "claude",
      SANDBOX,
      { skills: SKILLS, teamNotes: null, userSettings },
      {
        AGENT_BROWSER_ARGS: "",
        ANTHROPIC_BASE_URL: "https://gateway.example.com",
      },
    );

    assert.partialDeepStrictEqual(agent.sessionMeta, {
      claudeCode: {
        options: {
          settings: {
            apiKeyHelper: "~/bin/anthropic-key",
            model: "haiku",
            sandbox: { enabled: false },
          },
        },
      },
    });
    assert.equal(agent.env.ANTHROPIC_BASE_URL, "https://gateway.example.com");
    assert.equal(agent.sessionMode(agent.env), "default");
    assert.equal(agent.env.AGENT_BROWSER_ARGS, "--no-sandbox");
  });

  it("keeps claude's own sandbox off, whatever the founder's settings say", () => {
    assert.partialDeepStrictEqual(acpAgentFor("claude", SANDBOX, SETUP).sessionMeta, {
      claudeCode: { options: { settings: { sandbox: { enabled: false } } } },
    });
  });
});

const onMac = process.platform === "darwin";

const ENV_NAMING_AGENT = `
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { agentCapabilities: {}, protocolVersion: 1 } });
  if (method === "session/new") send({ id, result: { sessionId: "s1" } });
  if (method === "session/set_mode") send({ id, result: {} });
  if (method === "session/prompt") {
    const content = { text: JSON.stringify(Object.keys(process.env)), type: "text" };
    send({ method: "session/update", params: { sessionId: "s1", update: { content, sessionUpdate: "agent_message_chunk" } } });
    send({ id, result: { stopReason: "end_turn" } });
  }
});
`;

describe("the environment an agent is spawned with", () => {
  const founder = {
    ANTHROPIC_API_KEY: "sk-ant-founder",
    STRIPE_SECRET_KEY: "sk_live_founder",
    VERCEL_TOKEN: "vercel-founder",
  };

  const touched = [...Object.keys(founder), "CLAUDE_BIN", "CODEX_BIN"];
  const previous = Object.fromEntries(touched.map((key) => [key, process.env[key]]));
  const names = z.array(z.string());
  let cwd = "";

  beforeEach(() => {
    cwd = mkdtempSync(path.join(tmpdir(), "idlebiz-run-env-"));
    Object.assign(process.env, founder);
  });

  afterEach(() => {
    rmSync(cwd, { force: true, recursive: true });

    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        // oxlint-disable-next-line typescript/no-dynamic-delete -- process.env stringifies an assigned undefined; delete is the only unset
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it("holds none of IdleBiz's keys, even when main's own env has them", async () => {
    const agent = acpAgentFor("claude", SANDBOX, SETUP);

    const { end, summary } = await runAcpTurn({
      agent: { ...agent, command: [process.execPath, "-e", ENV_NAMING_AGENT] },
      cwd,
      env: { IDLEBIZ_RUN_TOKEN: "run" },
      idleTimeoutMs: 0,
      maxSessionMs: 0,
      onEvent: () => {},
      onPermission: () => Promise.resolve({ allow: true }),
      prompt: () => "work",
      teardownGraceMs: 100,
    });

    assert.deepEqual(end, { kind: "completed" });
    const spawnedWith = names.parse(parseJson(summary));
    assert.ok(!spawnedWith.includes("VERCEL_TOKEN"));
    assert.ok(!spawnedWith.includes("STRIPE_SECRET_KEY"));
    assert.ok(
      new Set(spawnedWith).isSupersetOf(
        new Set(["ANTHROPIC_API_KEY", "IDLEBIZ_RUN_TOKEN", "PATH"]),
      ),
    );
  });

  it("probes a CLI's login in the env its runs get", { skip: !onMac }, async () => {
    const seen = path.join(cwd, "seen.json");
    const cli = path.join(cwd, "claude");
    const script = `require("node:fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify(Object.keys(process.env)));`;
    writeFileSync(cli, `#!/usr/bin/env node\n${script}\n`, { mode: 0o755 });
    process.env.CLAUDE_BIN = cli;
    process.env.CODEX_BIN = path.join(cwd, "no-codex");

    const scratch: Sandbox["scratch"][number] = { match: "subpath", path: realpathSync(cwd) };

    const pool = createRunnerPool({
      checkSandbox: () => Promise.resolve({ kind: "sandboxed" }),
      resolveSandbox: () => Promise.resolve({ ...SANDBOX, scratch: [scratch] }),
    });

    pool.init();
    await pool.hasAnyRunner();
    const probedWith = names.parse(parseJson(readFileSync(seen, "utf-8")));
    assert.ok(!probedWith.includes("VERCEL_TOKEN"));
    assert.ok(probedWith.includes("ANTHROPIC_API_KEY"));
  });
});
