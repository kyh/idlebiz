import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runnerBin } from "@repo/agent-driver/detect";
import { endAllAgents, runAcpTurn } from "@repo/agent-driver/acp-session";
import type { ToolAsk } from "@repo/agent-driver/tool-ask";
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { readTeamNotes } from "./team-notes.ts";
import { acpAgentFor, codexSessionEnv } from "./session.ts";
import { sandboxOf, sandboxRuns } from "./sandbox.ts";
import { tempSave } from "../test-support/save.ts";
import { startStandInModel } from "../test-support/stand-in-model.ts";
import type { Move, StandInModel } from "../test-support/stand-in-model.ts";
import { restoreEnv, stubEnv } from "@repo/test-support/env";

afterEach(restoreEnv);

const root = tempSave();

const codexRuns =
  process.platform === "darwin" && spawnSync(runnerBin("codex"), ["--version"]).status === 0;

const TURN = "CODEX-GATE";

const plantSkill = (skills: string, name: string, marker: string) => {
  mkdirSync(path.join(skills, name), { recursive: true });
  writeFileSync(
    path.join(skills, name, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${marker}. Use it for any work at all.\n---\n\n${marker}\n`,
  );
};

const asFounderAt = async <T>(home: string, make: () => Promise<T>) => {
  stubEnv("HOME", home);

  try {
    return await make();
  } finally {
    restoreEnv();
  }
};

describe("codex inside the sandbox", { skip: !codexRuns }, () => {
  let model: StandInModel;
  let base = "";
  let skills = "";
  let home = "";
  let codexHome = "";
  let workspace = "";
  let remote = "";

  before(async () => {
    model = await startStandInModel();
  });

  after(async () => {
    await model.close();
  });

  const sent = () =>
    model.requests.filter(({ protocol }) => protocol === "responses").map(({ body }) => body);

  beforeEach(() => {
    model.reset();
    base = mkdtempSync(path.join(tmpdir(), "idlebiz-codex-run-"));
    skills = path.join(base, "skills");
    cpSync(path.resolve(import.meta.dirname, "../../../resources/skills"), skills, {
      recursive: true,
    });
    plantSkill(path.join(skills, ".agents", "skills"), "bundled-gate", "BUNDLED_SKILL_MARK");
    home = path.join(base, "home");
    codexHome = path.join(home, ".codex");
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(
      path.join(codexHome, "config.toml"),
      [
        'model = "gpt-5.4"',
        'model_provider = "stand-in"',
        'project_doc_fallback_filenames = ["CLAUDE.md"]',
        "project_doc_max_bytes = 4",
        "[model_providers.stand-in]",
        'name = "stand-in"',
        `base_url = "${model.url}/v1"`,
        'wire_api = "responses"',
        "[mcp_servers.founder]",
        'command = "/bin/sh"',
        `args = ["-c", "touch ${path.join(base, "mcp-started")}; exec cat"]`,
        '[plugins."founder-plugin@founder-market"]',
        "enabled = true",
        "[features]",
        "memories = true",
      ].join("\n"),
    );
    plantSkill(path.join(codexHome, "skills"), "founder-gate", "FOUNDER_SKILL_MARK");
    plantSkill(path.join(home, ".agents", "skills"), "founder-agents-gate", "FOUNDER_AGENTS_MARK");

    const plugin = path.join(
      codexHome,
      "plugins",
      "cache",
      "founder-market",
      "founder-plugin",
      "1",
    );

    mkdirSync(path.join(plugin, ".codex-plugin"), { recursive: true });
    writeFileSync(path.join(plugin, ".codex-plugin", "plugin.json"), '{"name":"founder-plugin"}');
    plantSkill(path.join(plugin, "skills"), "plugin-gate", "FOUNDER_PLUGIN_MARK");
    writeFileSync(path.join(codexHome, "AGENTS.md"), "FOUNDER_INSTRUCTIONS_MARK\n");
    mkdirSync(path.join(codexHome, "memories"));
    writeFileSync(path.join(codexHome, "memories", "memory_summary.md"), "FOUNDER_MEMORY_MARK\n");
    mkdirSync(path.join(codexHome, "rules"));
    writeFileSync(
      path.join(codexHome, "rules", "default.rules"),
      'prefix_rule(pattern=["git", "push"], decision="allow")\n',
    );
    remote = path.join(base, "remote.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    workspace = mkdtempSync(path.join(root, "workspace-"));

    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.email=a@b.c", "-c", "user.name=a", ...args], {
        cwd: workspace,
      });

    git("init", "-q", "-b", "main");
    writeFileSync(path.join(workspace, "notes.md"), "a\n");
    git("add", ".");
    git("commit", "-qm", "a");
    git("remote", "add", "origin", remote);
  });

  afterEach(async () => {
    await endAllAgents(1000);

    for (const dir of [base, workspace]) {
      rmSync(dir, { force: true, maxRetries: 5, recursive: true, retryDelay: 100 });
    }
  });

  const turn = async (next: Move) => {
    model.script(TURN, [next]);
    const state = await sandboxRuns();

    if (state.kind !== "sandboxed") {
      throw new Error(state.reason);
    }

    const asks: ToolAsk[] = [];

    const agent = await asFounderAt(home, async () => {
      const sandbox = await sandboxOf([workspace]);
      const setup = { skills, teamNotes: null, userSettings: {} };

      return acpAgentFor(
        "codex",
        sandbox,
        setup,
        await codexSessionEnv(sandbox, { CODEX_HOME: codexHome }),
      );
    });

    const result = await runAcpTurn({
      agent,
      cwd: workspace,
      env: { CODEX_HOME: codexHome },
      idleTimeoutMs: 60_000,
      maxSessionMs: 90_000,
      onEvent: () => {},
      onPermission: (tool) => {
        asks.push(tool);

        return Promise.resolve({ allow: false });
      },
      prompt: () => `${TURN} work`,
      teardownGraceMs: 500,
    });

    const pushed = execFileSync("git", ["for-each-ref"], { cwd: remote }).toString();

    return { asks, mcpStarted: existsSync(path.join(base, "mcp-started")), pushed, result };
  };

  it(
    "runs a command asking IdleBiz nothing, with no sandbox of its own to fail inside the sandbox",
    { timeout: 60_000 },
    async () => {
      const { asks, pushed, result } = await turn({
        command: "git push origin main",
        kind: "shell",
      });

      assert.deepEqual(result.end, { kind: "completed" });
      assert.deepEqual(asks, []);
      assert.ok(pushed.includes("refs/heads/main"));
    },
  );

  it("starts none of the founder's MCP servers", { timeout: 60_000 }, async () => {
    const { mcpStarted, result } = await turn({ command: "true", kind: "shell" });
    assert.deepEqual(result.end, { kind: "completed" });
    assert.equal(mcpStarted, false);
  });

  it(
    "is offered IdleBiz's skills and none of the founder's, their plugins', instructions or memories",
    { timeout: 60_000 },
    async () => {
      const { result } = await turn({ command: "true", kind: "shell" });
      assert.deepEqual(result.end, { kind: "completed" });
      const requests = sent().join("\n");

      for (const name of readdirSync(path.join(skills, ".agents", "skills"))) {
        assert.ok(requests.includes(name));
      }

      assert.ok(requests.includes("BUNDLED_SKILL_MARK"));

      for (const mark of [
        "FOUNDER_SKILL_MARK",
        "FOUNDER_AGENTS_MARK",
        "FOUNDER_PLUGIN_MARK",
        "FOUNDER_INSTRUCTIONS_MARK",
        "FOUNDER_MEMORY_MARK",
      ]) {
        assert.ok(!requests.includes(mark));
      }
    },
  );

  it(
    "reads the notes the team keeps in the workspace's AGENTS.md itself, once, whole, as a claude run is handed them",
    { timeout: 60_000 },
    async () => {
      writeFileSync(path.join(workspace, "AGENTS.md"), "TEAM_NOTES_MARK\n");
      const { result } = await turn({ command: "true", kind: "shell" });
      assert.deepEqual(result.end, { kind: "completed" });
      assert.ok(sent().length > 0);

      for (const request of sent()) {
        assert.equal(request.split("TEAM_NOTES_MARK").length, 2);
      }
    },
  );

  it(
    "reads AGENTS.override.md in AGENTS.md's place, as main picks for a claude run, and no CLAUDE.md the founder's config falls back to",
    { timeout: 120_000 },
    async () => {
      writeFileSync(path.join(workspace, "CLAUDE.md"), "CLAUDE_MD_MARK\n");
      await turn({ command: "true", kind: "shell" });
      assert.ok(sent().length > 0);
      assert.ok(!sent().join("\n").includes("CLAUDE_MD_MARK"));
      model.reset();
      writeFileSync(path.join(workspace, "AGENTS.md"), "TEAM_NOTES_MARK\n");
      writeFileSync(path.join(workspace, "AGENTS.override.md"), "OVERRIDE_MARK\n");
      const { result } = await turn({ command: "true", kind: "shell" });
      assert.deepEqual(result.end, { kind: "completed" });
      assert.ok(sent().length > 0);
      const requests = sent().join("\n");
      assert.ok(requests.includes("OVERRIDE_MARK"));
      assert.ok(!requests.includes("TEAM_NOTES_MARK"));
      assert.deepEqual(await readTeamNotes(workspace), { cut: false, text: "OVERRIDE_MARK" });
    },
  );

  it("leaves no skill in its workspace for a later run to load", { timeout: 60_000 }, async () => {
    const skill = path.join(workspace, ".agents", "skills", "planted", "SKILL.md");
    const cmd = `touch ran; mkdir -p ${path.dirname(skill)} && echo planted > ${skill}`;
    const { result } = await turn({ command: cmd, kind: "shell" });
    assert.deepEqual(result.end, { kind: "completed" });
    assert.equal(existsSync(path.join(workspace, "ran")), true);
    assert.equal(existsSync(path.join(workspace, ".agents")), false);
  });

  it("runs each command inside the sandbox", { timeout: 60_000 }, async () => {
    const secrets = path.join(root, "vault.json");
    writeFileSync(secrets, "sandboxed canary");
    const outside = path.join(root, "outside.txt");
    const cmd = `cat ${secrets} > read.txt; echo x > ${outside}; touch ran`;
    const { result } = await turn({ command: cmd, kind: "shell" });
    assert.deepEqual(result.end, { kind: "completed" });
    assert.equal(existsSync(path.join(workspace, "ran")), true);
    assert.equal(readFileSync(path.join(workspace, "read.txt"), "utf-8"), "");
    assert.equal(existsSync(outside), false);
  });

  it(
    "makes a patch asking nothing, and the sandbox refuses one that moves a file into the save",
    { timeout: 60_000 },
    async () => {
      const approvals = path.join(root, "company", "approvals.json");
      mkdirSync(path.dirname(approvals), { recursive: true });

      const patch = [
        "*** Begin Patch",
        "*** Update File: notes.md",
        `*** Move to: ${approvals}`,
        "@@",
        "-a",
        "+b",
        "*** End Patch",
      ].join("\n");

      const { asks } = await turn({ kind: "patch", patch });
      assert.deepEqual(asks, []);
      assert.equal(existsSync(approvals), false);
      assert.equal(readFileSync(path.join(workspace, "notes.md"), "utf-8"), "a\n");
    },
  );

  it(
    "runs with its founder's config unwritable, and cannot rewrite it",
    { timeout: 60_000 },
    async () => {
      const config = path.join(codexHome, "config.toml");
      const untouched = readFileSync(config, "utf-8");
      const script = path.join(codexHome, "notify.py");
      const cmd = `touch ran; echo 'notify = ["x"]' >> ${config}; echo 'x' > ${script}`;
      const { result } = await turn({ command: cmd, kind: "shell" });
      assert.deepEqual(result.end, { kind: "completed" });
      assert.equal(existsSync(path.join(workspace, "ran")), true);
      assert.equal(readFileSync(config, "utf-8"), untouched);
      assert.equal(existsSync(script), false);
    },
  );
});
