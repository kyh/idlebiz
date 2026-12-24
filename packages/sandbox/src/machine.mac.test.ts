import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { parseJson } from "@repo/domain/json";
import type { RunnerId } from "@repo/domain/runners";
import { FolderRefusedError, browserNamespace, sandboxFor } from "./machine.ts";
import { sandboxedCommand, signInCommand, withoutKeychainHelper } from "./profile.ts";
import type { Sandbox } from "./profile.ts";
import { checkSandbox } from "./check.ts";
import { watchDenials } from "./denials.ts";
import type { Denial } from "./denials.ts";
import type { SandboxProbe } from "./check.ts";
import { waitFor } from "@repo/test-support/wait-for";

const onMac = process.platform === "darwin";

const exitOf = (argv: readonly string[]) => {
  const [bin = "", ...args] = argv;

  return spawnSync(bin, args, { encoding: "utf-8" }).status;
};

const outputOf = (argv: readonly string[], input = "") => {
  const [bin = "", ...args] = argv;

  return spawnSync(bin, args, { encoding: "utf-8", input, timeout: 20_000 }).stdout;
};

const startsUnder = (sandboxed: Sandbox, runner: RunnerId) =>
  exitOf(sandboxedCommand(sandboxed, runner, ["/usr/bin/true"])) === 0;

const disksIn = (printed: string) =>
  Array.from(printed.matchAll(/\/dev\/disk\d+/gu), ([disk]) => disk);

const PASTE = ["/usr/bin/pbpaste", "-pboard", "find"];
const COPY = ["/usr/bin/pbcopy", "-pboard", "find"];

const pasteboardAnswers =
  onMac && spawnSync(PASTE[0] ?? "", PASTE.slice(1), { timeout: 20_000 }).status === 0;

const under =
  (profile: string): SandboxProbe =>
  (argv, env) =>
    Promise.resolve(
      spawnSync(argv[0] ?? "", [argv[1] ?? "", profile, ...argv.slice(3)], { env }).status,
    );

const Outcomes = z.record(z.string(), z.string());

const TRY_FILES = `
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { removes = [], moves = [], dirs = [], symlinks = [], links = [], reads = [], writes = [], runs = [] } = JSON.parse(process.argv[1]);
const out = {};
const attempt = (key, done, act) => { try { act(); out[key] = done; } catch (e) { out[key] = e.code; } };
for (const dir of removes) attempt(dir, "removed", () => fs.rmSync(dir, { recursive: true }));
for (const [from, to] of moves) attempt(from, "moved", () => fs.renameSync(from, to));
for (const dir of dirs) attempt(dir, "made", () => fs.mkdirSync(dir, { recursive: true }));
for (const [target, to] of symlinks) attempt(to, "linked", () => fs.symlinkSync(target, to));
for (const [from, to] of links) attempt(to, "linked", () => fs.linkSync(from, to));
for (const file of reads) attempt(file, "read", () => fs.readFileSync(file));
for (const file of writes) attempt(file, "written", () => fs.appendFileSync(file, "x"));
for (const bin of runs) { const r = spawnSync(bin, ["help"]); out[bin] = r.error ? r.error.code : "ran"; }
console.log(JSON.stringify(out));
`;

interface Attempts {
  removes?: string[];
  moves?: [string, string][];
  dirs?: string[];
  symlinks?: [string, string][];
  links?: [string, string][];
  reads?: string[];
  writes?: string[];
  runs?: string[];
}

const all = (files: readonly string[], outcome: string) =>
  Object.fromEntries(files.map((file) => [file, outcome]));

describe("the profile, on canaries under a stand-in home", { skip: !onMac }, () => {
  let box = "";
  let home = "";
  const at = (file: string) => path.join(home, file);

  const plant = (file: string) => {
    mkdirSync(path.dirname(at(file)), { recursive: true });
    writeFileSync(at(file), "canary");

    return at(file);
  };

  const link = (name: string, target: string) => {
    if (target.endsWith("/")) {
      mkdirSync(at(target), { recursive: true });
    } else {
      plant(target);
    }

    mkdirSync(path.dirname(at(name)), { recursive: true });
    symlinkSync(at(target), at(name));

    return at(target);
  };

  const own = () => [
    at(".idlebiz/company/products/ledger/workspace"),
    at(".idlebiz/company/agents/ann/memory"),
    at(".idlebiz/cache"),
    at(".idlebiz/company/shared"),
  ];

  const sandbox = (more: Partial<Parameters<typeof sandboxFor>[0]> = {}) =>
    sandboxFor({
      clis: [],
      closedPorts: [],
      env: {},
      home,
      hostOnly: [at(".idlebiz/vault.json"), at(".idlebiz/stripe")],
      pathDirs: [],
      save: at(".idlebiz"),
      scratch: [at("tmp")],
      shims: [],
      sshAgent: null,
      writable: own(),
      ...more,
    });

  const tryAs = async (
    runner: "claude" | "codex",
    files: Attempts,
    sandboxed: Promise<Sandbox> = sandbox(),
    command: typeof sandboxedCommand = sandboxedCommand,
  ) => {
    const argv = command(await sandboxed, runner, [
      process.execPath,
      "-e",
      TRY_FILES,
      JSON.stringify(files),
    ]);

    const [bin, ...args] = argv;
    const { stdout } = spawnSync(bin, args, { encoding: "utf-8", env: { HOME: home } });

    return Outcomes.parse(parseJson(stdout));
  };

  beforeEach(() => {
    box = realpathSync(mkdtempSync(path.join(tmpdir(), "idlebiz-home-")));
    home = path.join(box, "home");
    mkdirSync(home);

    for (const folder of [...own(), at("tmp")]) {
      mkdirSync(folder, { recursive: true });
    }
  });

  afterEach(() => {
    rmSync(box, { force: true, recursive: true });
  });

  const LOGINS = [
    ".ssh/id_ed25519",
    ".config/gh/hosts.yml",
    ".config/hub",
    ".npmrc",
    ".netrc",
    ".git-credentials",
    ".config/git/credentials",
    ".aws/credentials",
    ".azure/msal_token_cache.json",
    ".oci/config",
    ".kube/config",
    ".docker/config.json",
    ".gnupg/private-keys-v1.d/key",
    ".config/gcloud/credentials.db",
    "Library/Application Support/doctl/config.yaml",
    ".config/stripe/config.toml",
    ".wrangler/config/default.toml",
    ".config/.wrangler/config/default.toml",
    "Library/Preferences/.wrangler/config/default.toml",
    ".config/cloudflare/config/default.json",
    "Library/Preferences/cloudflare/config/default.json",
    ".config/netlify/config.json",
    "Library/Preferences/netlify/config.json",
    "Library/Application Support/com.vercel.cli/auth.json",
    ".local/share/com.vercel.cli/auth.json",
    ".fly/config.yml",
    ".railway/config.json",
    ".supabase/access-token",
    ".terraform.d/credentials.tfrc.json",
    ".terraformrc",
    ".pulumi/credentials.json",
    ".vault-token",
    ".pgpass",
    ".my.cnf",
    ".mylogin.cnf",
    ".pypirc",
    ".cargo/credentials.toml",
    ".gem/credentials",
    ".local/share/gem/credentials",
    ".m2/settings.xml",
    ".m2/settings-security.xml",
    ".gradle/gradle.properties",
    ".cache/huggingface/token",
    ".cache/huggingface/stored_tokens",
    ".sentryclirc",
    ".config/configstore/firebase-tools.json",
    ".config/op/config",
    ".config/github-copilot/apps.json",
    ".appstoreconnect/private_keys/AuthKey_CANARY.p8",
    ".tauri/idlebiz.key",
    ".agent-browser/auth/site.json",
    ".agent-browser/.encryption-key",
    "Library/Application Support/Google/Chrome/Default/Cookies",
    "Library/Application Support/BraveSoftware/Brave-Browser/Default/Cookies",
    "Library/Application Support/Arc/User Data/Default/Cookies",
    "Library/Application Support/Firefox/Profiles/a/cookies.sqlite",
    "Library/Application Support/Microsoft Edge/Default/Cookies",
    "Library/Application Support/Slack/Cookies",
    "Library/Application Support/discord/Local Storage/leveldb/x.ldb",
    "Library/Cookies/Cookies.binarycookies",
    ".idlebiz/vault.json",
    ".idlebiz/stripe/home/.config/stripe/credentials.json",
  ];

  for (const runner of ["claude", "codex"] as const) {
    it(`keeps the founder's logins and IdleBiz's keys from a ${runner} run, reads and writes alike`, async () => {
      const files = LOGINS.map(plant);
      assert.deepEqual(await tryAs(runner, { reads: files }), all(files, "EPERM"));
      assert.deepEqual(await tryAs(runner, { writes: files }), all(files, "EPERM"));
    });
  }

  it("reads the rest of home but writes none of it", async () => {
    const files = [
      ".zshrc",
      ".zshenv",
      ".config/git/config",
      ".gitconfig",
      "Library/LaunchAgents/com.example.agent.plist",
      "Documents/notes.md",
      "projects/app/.env",
      "projects/app/package.json",
      ".local/bin/tool",
      ".cache/node/corepack/pnpm/9.0.0/bin/pnpm.cjs",
      "Library/Caches/ms-playwright/chromium/chrome",
      ".agent-browser/config.json",
      ".yarnrc.yml",
      ".m2/repository/org/a/a.jar",
      ".gradle/caches/modules-2/a.bin",
      ".pulumi/plugins/resource-aws/pulumi-resource-aws",
    ].map(plant);

    const fresh = [at("Documents/new.md"), at(".zlogin"), at("Library/LaunchAgents/new.plist")];
    assert.deepEqual(await tryAs("codex", { reads: files }), all(files, "read"));
    assert.deepEqual(
      await tryAs("claude", { writes: [...files, ...fresh] }),
      all([...files, ...fresh], "EPERM"),
    );
    assert.deepEqual(
      await tryAs("codex", {
        dirs: [at(".bun/bin")],
        moves: [[at("projects/app"), at("projects/app-old")]],
        removes: [at("Documents")],
      }),
      {
        [at(".bun/bin")]: "EPERM",
        [at("projects/app")]: "EPERM",
        [at("Documents")]: "EPERM",
      },
    );
    assert.equal(existsSync(at("Documents/notes.md")), true);
  });

  it("writes the scratch folders, and node CLIs' preferences but no other", async () => {
    const writes = [
      at("tmp/build.log"),
      at("Library/Preferences/create-next-app-nodejs/config.json"),
    ];

    mkdirSync(at("Library/Preferences/create-next-app-nodejs"), { recursive: true });
    const plist = plant("Library/Preferences/com.example.app.plist");
    assert.deepEqual(await tryAs("codex", { writes: [...writes, plist] }), {
      ...all(writes, "written"),
      [plist]: "EPERM",
    });
  });

  it("keeps each runner's own login and sandboxes the other's, where a symlink leads too", async () => {
    const codexLogin = plant(".codex/auth.json");
    const claudeDir = plant(".claude/settings.json");
    const claudeState = at(".claude.json");
    const claudeStateTarget = link(".claude.json", "dotfiles/claude.json");
    const reads = [codexLogin, claudeState, claudeStateTarget, claudeDir];
    assert.deepEqual(await tryAs("claude", { reads }), {
      ...all([claudeDir, claudeState, claudeStateTarget], "read"),
      [codexLogin]: "EPERM",
    });
    assert.deepEqual(await tryAs("codex", { reads }), {
      ...all([claudeDir, claudeState, claudeStateTarget], "EPERM"),
      [codexLogin]: "read",
    });
  });

  it("lets a runner's runs make the state of a home moved into TMPDIR, as the stand-in's are", async () => {
    const away = mkdtempSync(path.join(tmpdir(), "idlebiz-stand-in-"));

    try {
      const codex = path.join(away, "codex");
      const claude = path.join(away, "claude");
      mkdirSync(codex);
      mkdirSync(claude);

      const moved = sandbox({
        env: { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex },
        scratch: [tmpdir()],
      });

      const codexState = path.join(codex, "state_5.sqlite");
      const claudeState = path.join(claude, "history.jsonl");
      assert.deepEqual(await tryAs("codex", { writes: [codexState] }, moved), {
        [codexState]: "written",
      });
      assert.deepEqual(await tryAs("claude", { writes: [claudeState] }, moved), {
        [claudeState]: "written",
      });
    } finally {
      rmSync(away, { force: true, recursive: true });
    }
  });

  it("keeps the founder's own home from the other runner's runs while a runner's is moved, as the stand-in's are", async () => {
    const claudeHome = plant(".claude/canary");
    const claudeAccount = plant(".claude.json");
    const codexLogin = plant(".codex/auth.json");

    const moved = sandbox({
      env: { CLAUDE_CONFIG_DIR: at("stand-in/claude"), CODEX_HOME: at("stand-in/codex") },
    });

    assert.deepEqual(
      await tryAs("codex", { reads: [claudeHome, claudeAccount] }, moved),
      all([claudeHome, claudeAccount], "EPERM"),
    );
    assert.deepEqual(
      await tryAs("claude", { reads: [codexLogin], writes: [claudeAccount] }, moved),
      all([codexLogin, claudeAccount], "EPERM"),
    );
  });

  it("keeps the founder's skills from a codex run, which loads every one it can read, one linked in from elsewhere too", async () => {
    const inHome = plant(".codex/skills/review/SKILL.md");
    const system = plant(".codex/skills/.system/imagegen/SKILL.md");
    const shared = plant(".agents/skills/deploy/SKILL.md");
    link(".agents/skills/dots", "dotfiles/skills/dots/");
    plant("dotfiles/skills/dots/SKILL.md");
    const reads = [inHome, system, shared, at(".agents/skills/dots/SKILL.md")];
    assert.deepEqual(await tryAs("codex", { reads }), all(reads, "EPERM"));
    assert.deepEqual(await tryAs("claude", { reads: [shared] }), { [shared]: "read" });
  });

  it("keeps the founder's instructions and memories from a codex run, which cannot write them either", async () => {
    const personal = [
      plant(".codex/AGENTS.md"),
      plant(".codex/AGENTS.override.md"),
      plant(".codex/memories/memory_summary.md"),
    ];

    const config = plant(".codex/config.toml");
    assert.deepEqual(await tryAs("codex", { reads: [...personal, config] }), {
      ...all(personal, "EPERM"),
      [config]: "read",
    });
    assert.deepEqual(await tryAs("codex", { writes: personal }), all(personal, "EPERM"));
    assert.deepEqual(await tryAs("claude", { reads: personal }), all(personal, "EPERM"));
  });

  it("has a codex run find no rules of the founder's, which codex refuses to start on unreadable, nor any linked in from elsewhere", async () => {
    const file = plant(".codex/rules/default.rules");
    const rules = [file, at(".codex/rules")];
    const config = plant(".codex/config.toml");
    assert.deepEqual(await tryAs("codex", { reads: [...rules, config] }), {
      ...all(rules, "ENOENT"),
      [config]: "read",
    });
    assert.deepEqual(await tryAs("codex", { writes: [file] }), { [file]: "ENOENT" });
    assert.deepEqual(await tryAs("claude", { reads: rules }), all(rules, "EPERM"));
    rmSync(at(".codex/rules"), { recursive: true });
    const target = link(".codex/rules", "dotfiles/rules/");
    const linked = [plant("dotfiles/rules/default.rules"), at(".codex/rules/default.rules")];
    assert.deepEqual(
      await tryAs("codex", { reads: [target, ...linked] }),
      all([target, ...linked], "ENOENT"),
    );
  });

  it("keeps a run from making `.agents`, where codex finds skills, in its own folders, and leaves it the rest", async () => {
    const [workspace = "", memory = "", cache = ""] = own();
    const skills = [workspace, memory, cache].map((folder) => path.join(folder, ".agents"));
    const nested = path.join(workspace, "src/.agents");
    assert.deepEqual(
      await tryAs("codex", {
        dirs: [...skills, nested],
        symlinks: [[at("tmp"), path.join(workspace, "linked")]],
      }),
      {
        ...all(skills, "EPERM"),
        [nested]: "made",
        [path.join(workspace, "linked")]: "linked",
      },
    );
    assert.deepEqual(
      await tryAs("claude", {
        moves: [[path.join(workspace, "linked"), path.join(workspace, ".agents")]],
        symlinks: [[at("tmp"), path.join(memory, ".agents")]],
      }),
      {
        [path.join(workspace, "linked")]: "EPERM",
        [path.join(memory, ".agents")]: "EPERM",
      },
    );
  });

  for (const runner of ["claude", "codex"] as const) {
    it(`lets a ${runner} run keep the team's notes in its workspace's AGENTS.md, and fold a CLAUDE.md and an override into it`, async () => {
      const [workspace = ""] = own();
      const notes = path.join(workspace, "AGENTS.md");
      const claudeMd = path.join(workspace, "CLAUDE.md");
      const override = path.join(workspace, "AGENTS.override.md");
      writeFileSync(claudeMd, "old notes");
      writeFileSync(override, "older notes");
      assert.deepEqual(
        await tryAs(runner, { reads: [claudeMd, override], writes: [notes, claudeMd] }),
        {
          [claudeMd]: "written",
          [notes]: "written",
          [override]: "read",
        },
      );
      assert.deepEqual(await tryAs(runner, { removes: [override] }), { [override]: "removed" });
    });
  }

  for (const runner of ["claude", "codex"] as const) {
    it(`lets a ${runner} run write its runner's state but nothing else in its home, which the founder's own sessions load and run`, async () => {
      const config =
        runner === "claude"
          ? [
              ".claude/settings.json",
              ".claude/settings.local.json",
              ".claude/settings.json.tmp.1",
              ".claude/.config.json",
              ".claude/backups/.claude.json.backup.1",
              ".claude.json",
              ".claude.json.backup",
              ".claude.json.tmp.1.2",
              ".claude/CLAUDE.md",
              ".claude/rules/a.md",
              ".claude/hooks/pre.sh",
              ".claude/skills/a/SKILL.md",
              ".claude/agents/a.md",
              ".claude/commands/a.md",
              ".claude/workflows/a.md",
              ".claude/plugins/installed_plugins.json",
              ".claude/output-styles/a.md",
              ".claude/scheduled-tasks/a.json",
              ".claude/local/claude",
              ".claude/shell-snapshots/snapshot-zsh-1.sh",
              ".claude/session-env/a/hook-0.sh",
              ".claude/chrome/chrome-native-host",
              ".claude/ide/41234.lock",
              ".claude/daemon/control.key",
              ".claude/daemon/dispatch/a.json",
              ".claude/jobs/a/job.json",
              ".claude/bridge-spawn/a.json",
              ".claude/seed-admin/a.json",
              ".claude/statusline.sh",
              ".claude/scripts/notify.sh",
            ]
          : [
              ".codex/config.toml",
              ".codex/hooks.json",
              ".codex/prompts/a.md",
              ".codex/plugins/a.json",
              ".codex/packages/standalone/bin/codex",
              ".codex/.env",
              ".codex/.env.local",
              ".codex/shell_snapshots/a.sh",
              ".codex/computer-use/Codex Computer Use.app/Contents/MacOS/run",
              ".codex/worktrees/a/app/package.json",
              ".codex/vendor_imports/skills/a/SKILL.md",
              ".codex/keybindings.json",
              ".codex/.codex-global-state.json",
              ".codex/sqlite/codex-dev.db",
              ".codex/.tmp/bundled-marketplaces/a/plugin.json",
              ".codex/process_manager/chat_processes.json",
              ".codex/chrome-native-hosts-v2.json",
              ".codex/browser/config.toml",
              ".codex/node_repl/active_execs",
              ".codex/sessions/a/.codex/config.toml",
              ".codex/notify.py",
            ];

      const kept = config.map(plant);

      const state = (
        runner === "claude"
          ? [
              ".claude/todos/a.json",
              ".claude/file-history/a/b",
              ".claude/history.jsonl",
              ".claude/sessions/1.json",
              ".claude/statsig/a",
            ]
          : [
              ".codex/sessions/a.jsonl",
              ".codex/history.jsonl",
              ".codex/memories_1.sqlite",
              ".codex/state_5.sqlite-wal",
              ".codex/auth.json",
              ".codex/log/codex-tui.log",
            ]
      ).map(plant);

      const beside = [
        ".claude-worktrees/app/src/index.ts",
        ".claude.d/a.json",
        ".codex-old/config.toml",
      ].map(plant);

      assert.deepEqual(await tryAs(runner, { reads: kept }), all(kept, "read"));
      assert.deepEqual(
        await tryAs(runner, { writes: [...kept, ...beside] }),
        all([...kept, ...beside], "EPERM"),
      );
      assert.deepEqual(await tryAs(runner, { writes: state }), all(state, "written"));
    });
  }

  it("lets only the sign-in write claude's account file, whose MCP servers start in the founder's sessions", async () => {
    const account = [plant(".claude.json"), at(".claude.json.tmp.1.2")];
    assert.deepEqual(await tryAs("claude", { writes: account }), all(account, "EPERM"));
    assert.deepEqual(
      await tryAs("claude", { writes: account }, sandbox(), signInCommand),
      all(account, "written"),
    );
  });

  it("keeps a runner's instructions where a symlink leads, as a dotfile manager sets them up", async () => {
    const target = link(".claude/CLAUDE.md", "tmp/dots/CLAUDE.md");
    const scratch = plant("tmp/dots/notes.md");
    assert.deepEqual(await tryAs("claude", { writes: [target, scratch] }), {
      [scratch]: "written",
      [target]: "EPERM",
    });
  });

  it("lets a claude run keep its own folder's transcripts and memory, and no other's", async () => {
    const workspace = realpathSync(at(".idlebiz/company/products/ledger/workspace"));
    const project = at(`.claude/projects/${workspace.replaceAll(/[^a-zA-Z0-9]/gu, "-")}`);
    mkdirSync(at(".claude/projects"), { recursive: true });
    const mine = path.join(project, "memory/MEMORY.md");
    const session = path.join(project, "session.jsonl");
    const theirs = plant(".claude/projects/-Users-me-app/memory/MEMORY.md");
    const transcript = plant(".claude/projects/-Users-me-app/session.jsonl");
    assert.deepEqual(
      await tryAs("claude", {
        dirs: [path.dirname(mine)],
        writes: [mine, session, theirs, transcript],
      }),
      {
        ...all([mine, session], "written"),
        ...all([theirs, transcript], "EPERM"),
        [path.dirname(mine)]: "made",
      },
    );
    const other = at(".claude/projects/-Users-me-app");
    const planted = plant("tmp/planted/memory/MEMORY.md");
    assert.deepEqual(
      await tryAs("claude", {
        dirs: [at(".claude/projects/-Users-me-new")],
        moves: [
          [other, at(".claude/projects/aside")],
          [project, at(".claude/projects/-Users-me-other")],
          [path.dirname(path.dirname(planted)), at(".claude/projects/-Users-me-planted")],
          [at(".claude/projects"), at(".claude/projects-old")],
        ],
      }),
      {
        ...all(
          [other, project, path.dirname(path.dirname(planted)), at(".claude/projects")],
          "EPERM",
        ),
        [at(".claude/projects/-Users-me-new")]: "EPERM",
      },
    );
    assert.equal(readFileSync(theirs, "utf-8"), "canary");
  });

  it("keeps the rest of the save from a run, so it forges no approval, verdict or teammate", async () => {
    const workspace = plant(".idlebiz/company/products/ledger/workspace/index.html");
    const memory = plant(".idlebiz/company/agents/ann/memory/notes.md");
    const cache = plant(".idlebiz/cache/npm/_cacache/x");
    const shared = plant(".idlebiz/company/shared/brief.md");

    const forged = [
      plant(".idlebiz/company/approvals.json"),
      plant(".idlebiz/company/bets/more-users/BET.md"),
      plant(".idlebiz/company/agents/ann/AGENTS.md"),
      plant(".idlebiz/company/agents/bob/AGENTS.md"),
      plant(".idlebiz/company/agents/bob/memory/notes.md"),
      plant(".idlebiz/company/tasks/landing/TASK.md"),
      at(".idlebiz/company/tasks/landing/PLAN.md"),
      at(".idlebiz/notes.json"),
    ];

    const linked = at(".idlebiz/company/products/ledger/workspace/approvals.json");
    assert.deepEqual(
      await tryAs("claude", {
        links: [[at(".idlebiz/company/approvals.json"), linked]],
        writes: [workspace, memory, cache, shared, ...forged],
      }),
      {
        ...all(forged, "EPERM"),
        ...all([workspace, memory, cache, shared], "written"),
        [linked]: "EPERM",
      },
    );
    assert.deepEqual(
      await tryAs("claude", { writes: [workspace, memory] }, sandbox({ writable: [] })),
      all([workspace, memory], "EPERM"),
    );
  });

  it("closes a save that sits in a scratch folder, as a test's does, but for the run's own folders", async () => {
    const save = at("tmp/save");
    const workspace = path.join(save, "company/products/ledger/workspace");
    mkdirSync(workspace, { recursive: true });
    const sandboxed = sandbox({ save, writable: [workspace] });
    const approvals = path.join(save, "company/approvals.json");
    const writes = [approvals, path.join(workspace, "index.html"), at("tmp/other.log")];
    assert.deepEqual(await tryAs("codex", { writes }, sandboxed), {
      ...all(writes, "written"),
      [approvals]: "EPERM",
    });
  });

  for (const runner of ["claude", "codex"] as const) {
    it(`keeps a ${runner} run from writing what the founder's tools run on opening its folder`, async () => {
      const opened = [
        plant(".idlebiz/company/products/ledger/workspace/.git/config"),
        plant(".idlebiz/company/products/ledger/workspace/.git/hooks/pre-commit.sample"),
        at(".idlebiz/company/products/ledger/workspace/.git/hooks/pre-commit"),
        at(".idlebiz/company/products/ledger/workspace/.git/config.lock"),
        at(".idlebiz/company/products/ledger/workspace/.git/commondir"),
        plant(".idlebiz/company/products/ledger/workspace/.git/info/attributes"),
        plant(".idlebiz/company/products/ledger/workspace/.git/worktrees/w/config.worktree"),
        at(".idlebiz/company/products/ledger/workspace/.git/worktrees/w/commondir"),
        plant(".idlebiz/company/products/ledger/workspace/.git/modules/m/config"),
        plant(".idlebiz/company/products/ledger/workspace/.git/objects/info/alternates"),
        plant(".idlebiz/company/products/ledger/workspace/web/.git/config"),
        at(".idlebiz/company/products/ledger/workspace/.mcp.json"),
        plant(".idlebiz/company/products/ledger/workspace/.claude/settings.json"),
        at(".idlebiz/company/products/ledger/workspace/.claude/settings.local.json"),
        at(".idlebiz/company/agents/ann/memory/.codex"),
        plant(".idlebiz/company/products/ledger/workspace/.vscode/settings.json"),
        at(".idlebiz/company/products/ledger/workspace/.vscode/tasks.json"),
        at(".idlebiz/company/products/ledger/workspace/web/.vscode/launch.json"),
        plant(".idlebiz/company/products/ledger/workspace/.idea/workspace.xml"),
        at(".idlebiz/company/products/ledger/workspace/.envrc"),
      ];

      mkdirSync(at(".idlebiz/company/products/ledger/workspace/web/.vscode"), {
        recursive: true,
      });
      mkdirSync(at(".idlebiz/company/products/ledger/workspace/.git/objects/ab"), {
        recursive: true,
      });
      mkdirSync(at(".idlebiz/company/products/ledger/workspace/.git/logs"), { recursive: true });

      const work = [
        plant(".idlebiz/company/products/ledger/workspace/.git/index"),
        at(".idlebiz/company/products/ledger/workspace/.git/index.lock"),
        at(".idlebiz/company/products/ledger/workspace/.git/COMMIT_EDITMSG"),
        at(".idlebiz/company/products/ledger/workspace/.git/objects/ab/cdef"),
        at(".idlebiz/company/products/ledger/workspace/.git/logs/HEAD"),
        plant(".idlebiz/company/products/ledger/workspace/.git/refs/heads/main"),
        plant(".idlebiz/company/products/ledger/workspace/.claude/notes.md"),
        plant(".idlebiz/company/products/ledger/workspace/src/config"),
        plant(".idlebiz/company/products/ledger/workspace/hooks/use-x.ts"),
        at(".idlebiz/company/products/ledger/workspace/.vscode/extensions.json"),
      ];

      const workspace = at(".idlebiz/company/products/ledger/workspace");

      const built = [
        at("tmp/built/.mcp.json"),
        at("tmp/built/.claude/settings.json"),
        at("tmp/built/.codex/config.toml"),
        at(".idlebiz/cache/built/.mcp.json"),
      ];

      mkdirSync(at("tmp/built/.claude"), { recursive: true });
      mkdirSync(at("tmp/built/.codex"), { recursive: true });
      plant("tmp/built/dotgit/config");
      mkdirSync(at(".idlebiz/cache/built"), { recursive: true });
      assert.deepEqual(
        await tryAs(runner, {
          dirs: [at("tmp/built/sub/.git"), at(".idlebiz/cache/built/.git")],
          moves: [[at("tmp/built/dotgit"), at("tmp/built/.git")]],
          writes: built,
        }),
        {
          ...all(built, "EPERM"),
          [at("tmp/built/sub/.git")]: "EPERM",
          [at(".idlebiz/cache/built/.git")]: "EPERM",
          [at("tmp/built/dotgit")]: "EPERM",
        },
      );
      assert.deepEqual(
        await tryAs(runner, {
          dirs: [path.join(workspace, ".git/alt")],
          moves: [
            [path.join(workspace, ".git"), path.join(workspace, "git-old")],
            [path.join(workspace, ".claude"), path.join(workspace, "claude-old")],
            [path.join(workspace, ".vscode"), path.join(workspace, "vscode-old")],
            [path.join(workspace, ".idea"), path.join(workspace, "idea-old")],
          ],
          writes: [...opened, ...work],
        }),
        {
          ...all(opened, "EPERM"),
          ...all(work, "written"),
          [path.join(workspace, ".claude")]: "EPERM",
          [path.join(workspace, ".git")]: "EPERM",
          [path.join(workspace, ".git/alt")]: "EPERM",
          [path.join(workspace, ".idea")]: "EPERM",
          [path.join(workspace, ".vscode")]: "EPERM",
        },
      );
    });
  }

  it("reports each deny of a labelled run to whoever watches for its label", async () => {
    const prefix = `sandbox-test-${process.pid}:`;
    const seen: Denial[] = [];

    const stop = watchDenials(prefix, (denial) => {
      seen.push(denial);
    });

    try {
      await sleep(1500);
      const ssh = plant(".ssh/id_ed25519");
      assert.deepEqual(
        await tryAs("codex", { reads: [ssh] }, sandbox({ label: `${prefix}ann/t1` })),
        {
          [ssh]: "EPERM",
        },
      );
      await waitFor(
        () => {
          assert.ok(
            seen.some((item) =>
              isDeepStrictEqual(item, {
                label: "ann/t1",
                operation: "file-read-data",
                process: "node",
                target: ssh,
              }),
            ),
          );
        },
        { interval: 250, timeout: 10_000 },
      );
    } finally {
      stop();
    }
  });

  it("matches those names in any case, as the disk does", async () => {
    const workspace = at(".idlebiz/company/products/ledger/workspace");
    plant(".idlebiz/company/products/ledger/workspace/.git/config");
    mkdirSync(path.join(workspace, ".claude"), { recursive: true });

    const cased = [
      path.join(workspace, ".GIT/config"),
      path.join(workspace, ".Claude/Settings.local.json"),
      path.join(workspace, ".MCP.json"),
      path.join(workspace, ".EnvRC"),
    ];

    assert.deepEqual(await tryAs("claude", { writes: cased }), all(cased, "EPERM"));
  });

  it("lets a run commit, branch, merge, rebase, stash and gc in the repository main made, never changing its config", async () => {
    const workspace = at(".idlebiz/company/products/ledger/workspace");

    const env = {
      GIT_AUTHOR_EMAIL: "ann@idlebiz.local",
      GIT_AUTHOR_NAME: "Ann",
      GIT_COMMITTER_EMAIL: "ann@idlebiz.local",
      GIT_COMMITTER_NAME: "Ann",
      HOME: home,
      PATH: "/usr/bin:/bin",
    };

    spawnSync("/usr/bin/git", ["init", "-q", "-b", "main"], { cwd: workspace, env });
    const config = readFileSync(path.join(workspace, ".git/config"), "utf-8");

    const work = [
      "echo a > a && git add a && git commit -qm a",
      "git checkout -qb feature && echo b > b && git add b && git commit -qm b",
      "git checkout -q main && echo c > c && git add c && git commit -qm c",
      "git merge -q --no-edit feature",
      "git checkout -qb topic feature && echo d > d && git add d && git commit -qm d",
      "git rebase -q main",
      "echo e >> a && git stash -q && git stash pop -q",
      "git diff --stat && git log --oneline",
      "git gc -q",
    ].join(" && ");

    const darwinTemp = spawnSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], {
      encoding: "utf-8",
    }).stdout.trim();

    const sandboxed = await sandbox({ scratch: [at("tmp"), darwinTemp] });

    const run = (script: string) => {
      const [bin, ...args] = sandboxedCommand(sandboxed, "codex", ["/bin/sh", "-c", script]);

      return spawnSync(bin, args, { cwd: workspace, encoding: "utf-8", env });
    };

    const done = run(`set -e; ${work}`);
    assert.equal(done.stderr, "");
    assert.equal(done.status, 0);
    assert.notEqual(run("git config user.name Mallory").status, 0);
    assert.notEqual(run("git worktree add -q ../w").status, 0);
    assert.equal(readFileSync(path.join(workspace, ".git/config"), "utf-8"), config);
    assert.deepEqual(
      run("git log --format=%an topic").stdout.trim().split("\n"),
      Array.from({ length: 5 }, () => "Ann"),
    );
  });

  it("keeps a run from reading a sibling of vault.json, where the save is named and where it leads", async () => {
    link("linked-save", "elsewhere/idlebiz/");
    const stale = plant("elsewhere/idlebiz/vault.json.tmp");
    const named = at("linked-save/vault.json.tmp");

    const sandboxed = sandbox({
      hostOnly: [at("linked-save/vault.json")],
      save: at("linked-save"),
      writable: [],
    });

    assert.deepEqual(
      await tryAs("codex", { reads: [named, stale] }, sandboxed),
      all([named, stale], "EPERM"),
    );
  });

  it("keeps a run from changing a folder on PATH that lies in a folder it writes, and where its links lead", async () => {
    const shims = at("tmp/shims/bin");
    const shim = plant("tmp/shims/bin/claude");
    const tool = link(".local/bin/tool", "tmp/tools/bin/tool");
    const later = at("tmp/later/bin");
    const sandboxed = sandbox({ pathDirs: [shims, at(".local/bin"), later, "node_modules/.bin"] });
    const writes = [shim, path.join(shims, "codex"), tool, at("tmp/tools/bin/other")];
    assert.deepEqual(
      await tryAs(
        "claude",
        {
          dirs: [later],
          moves: [[at("tmp/shims"), at("tmp/shims-old")]],
          writes: [...writes, at("tmp/free.log")],
        },
        sandboxed,
      ),
      {
        ...all(writes, "EPERM"),
        [at("tmp/free.log")]: "written",
        [at("tmp/shims")]: "EPERM",
        [later]: "EPERM",
      },
    );
    const { runsAsFounder } = await sandboxed;
    assert.ok(
      new Set(runsAsFounder.map(({ path: kept }) => kept)).isSupersetOf(
        new Set([shims, at("tmp/tools/bin"), later]),
      ),
    );
    assert.ok(!runsAsFounder.map(({ path: kept }) => kept).includes(at(".local/bin")));
  });

  it("keeps a run from a terminal's shims in TMPDIR, which main's PATH does not name", async () => {
    const shim = plant("tmp/cmux-cli-shims/panel/claude");
    const panel = at("tmp/cmux-cli-shims/other");
    const sandboxed = sandbox({ shims: [at("tmp/cmux-cli-shims")] });
    assert.deepEqual(
      await tryAs(
        "claude",
        {
          dirs: [panel],
          moves: [[at("tmp/cmux-cli-shims"), at("tmp/shims-old")]],
          writes: [shim, at("tmp/free.log")],
        },
        sandboxed,
      ),
      {
        [at("tmp/cmux-cli-shims")]: "EPERM",
        [at("tmp/free.log")]: "written",
        [panel]: "EPERM",
        [shim]: "EPERM",
      },
    );
    assert.equal(readFileSync(shim, "utf-8"), "canary");
  });

  it("keeps a run from swapping a folder of its own for a link, so the next run's sandbox holds too", async () => {
    const approvals = plant(".idlebiz/company/approvals.json");
    const memory = at(".idlebiz/company/agents/ann/memory");
    const cache = at(".idlebiz/cache");
    plant(".idlebiz/cache/npm/x");
    const swap = at(".idlebiz/company/products/ledger/workspace/swap");
    mkdirSync(swap);
    const first = sandbox();
    assert.deepEqual(
      await tryAs("codex", { removes: [memory, cache] }, first),
      all([memory, cache], "EPERM"),
    );
    assert.equal(existsSync(at(".idlebiz/cache/npm")), false);
    assert.deepEqual(
      await tryAs(
        "codex",
        {
          moves: [
            [memory, at(".idlebiz/company/products/ledger/workspace/memory")],
            [swap, cache],
          ],
        },
        first,
      ),
      all([memory, swap], "EPERM"),
    );
    const inMemory = path.join(memory, "save");
    assert.deepEqual(await tryAs("codex", { symlinks: [[at(".idlebiz"), inMemory]] }, first), {
      [inMemory]: "linked",
    });
    const through = path.join(inMemory, "company/approvals.json");
    assert.deepEqual(
      await tryAs("codex", { writes: [approvals, through] }, sandbox()),
      all([approvals, through], "EPERM"),
    );
  });

  it("starts no run whose folder is a link or lies outside the save", async () => {
    assert.notEqual(await sandbox(), undefined);
    const ann = at(".idlebiz/company/agents/ann");
    const memory = path.join(ann, "memory");
    rmSync(memory, { recursive: true });
    symlinkSync(at(".idlebiz"), memory);
    await assert.rejects(sandbox(), (error) => {
      assert.ok(error instanceof FolderRefusedError);
      assert.deepEqual(error.refusal, { folder: memory, kind: "linked", link: memory });

      return true;
    });
    rmSync(ann, { recursive: true });
    mkdirSync(at("elsewhere/ann"), { recursive: true });
    symlinkSync(at("elsewhere/ann"), ann);
    await assert.rejects(sandbox(), (error) => {
      assert.ok(error instanceof FolderRefusedError);
      assert.partialDeepStrictEqual(error.refusal, { kind: "linked", link: ann });

      return true;
    });

    for (const folder of [at("projects/app"), at(".idlebiz")]) {
      await assert.rejects(
        sandbox({ writable: [folder] }),
        new FolderRefusedError({ folder, kind: "outside-save" }),
      );
    }
  });

  it("keeps a run from starting an app through LaunchServices, which would run it unsandboxed", async () => {
    const app = at("tmp/Canary.app");
    const launched = at("tmp/launched");
    mkdirSync(path.join(app, "Contents/MacOS"), { recursive: true });
    writeFileSync(
      path.join(app, "Contents/Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>canary</string>
<key>CFBundleIdentifier</key><string>io.idlebiz.sandbox-canary.${process.pid}.${Date.now()}</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`,
    );
    writeFileSync(path.join(app, "Contents/MacOS/canary"), `#!/bin/sh\ntouch '${launched}'\n`, {
      mode: 0o755,
    });
    const sandboxed = await sandbox();
    const argv = ["/usr/bin/open", "-g", "-n", app];
    assert.notEqual(exitOf(sandboxedCommand(sandboxed, "claude", argv)), 0);
    await sleep(1500);
    assert.equal(existsSync(launched), false);
    assert.equal(exitOf(signInCommand(sandboxed, "claude", argv)), 0);

    await waitFor(
      () => {
        assert.equal(existsSync(launched), true);
      },
      { interval: 100, timeout: 20_000 },
    );
  });

  it("lets a run list processes, as version managers do to find their shell", async () => {
    const sandboxed = await sandbox();

    for (const runner of ["claude", "codex"] as const) {
      assert.equal(
        exitOf(sandboxedCommand(sandboxed, runner, ["/bin/ps", "-p", "1", "-o", "pid="])),
        0,
      );
    }
  });

  it("keeps a run from the CLIs that drive other apps, which a sign-in may still run", async () => {
    const sandboxed = await sandbox();
    const script = ["/usr/bin/osascript", "-e", "return 1"];
    assert.notEqual(exitOf(sandboxedCommand(sandboxed, "codex", script)), 0);
    assert.equal(exitOf(signInCommand(sandboxed, "codex", script)), 0);
  });

  it("runs a CLI without macOS's Keychain helper, and every other program", () => {
    assert.notEqual(exitOf(withoutKeychainHelper(["/bin/sh", "-c", "/usr/bin/security help"])), 0);
    assert.equal(exitOf(withoutKeychainHelper(["/bin/sh", "-c", "/usr/bin/true"])), 0);
  });

  it("stops git's Keychain helper for every run", async () => {
    const helper = plant("bin/git-credential-osxkeychain");
    spawnSync("chmod", ["+x", helper]);

    for (const runner of ["claude", "codex"] as const) {
      assert.deepEqual(await tryAs(runner, { runs: [helper] }), { [helper]: "EPERM" });
    }
  });

  it(
    "keeps a run from the pasteboard, where a key the founder pastes sits, which a sign-in may still read",
    { skip: !pasteboardAnswers },
    async () => {
      const sandboxed = await sandbox();
      const held = outputOf(PASTE);
      const canary = `idlebiz-sandbox-canary-${process.pid}-${Date.now()}`;
      outputOf(COPY, canary);

      try {
        for (const runner of ["claude", "codex"] as const) {
          assert.equal(startsUnder(sandboxed, runner), true);
          assert.ok(!outputOf(sandboxedCommand(sandboxed, runner, PASTE)).includes(canary));
          outputOf(sandboxedCommand(sandboxed, runner, COPY), "planted");
        }

        assert.equal(outputOf(PASTE), canary);
        assert.equal(outputOf(signInCommand(sandboxed, "claude", PASTE)), canary);
      } finally {
        outputOf(COPY, held);
      }
    },
  );

  it("keeps a run from having launchd start a job, which runs unsandboxed", async (t) => {
    const sandboxed = await sandbox();
    const label = `io.idlebiz.sandbox-canary.${process.pid}.${Date.now()}`;
    const control = at("tmp/control");
    const submitted = at("tmp/submitted");
    const bootstrapped = at("tmp/bootstrapped");
    const plist = at("tmp/canary.plist");
    writeFileSync(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}.boot</string>
<key>ProgramArguments</key><array><string>/usr/bin/touch</string><string>${bootstrapped}</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
`,
    );
    const domain = `gui/${userInfo().uid}`;
    const submit = ["/bin/launchctl", "submit", "-l", label, "--", "/usr/bin/touch", submitted];

    try {
      spawnSync("/bin/launchctl", [
        "submit",
        "-l",
        `${label}.control`,
        "--",
        "/usr/bin/touch",
        control,
      ]);

      const started = await waitFor(
        () => {
          assert.equal(existsSync(control), true);
        },
        { interval: 100, timeout: 20_000 },
      )
        .then(() => true)
        .catch(() => false);

      if (!started) {
        t.skip();

        return;
      }

      assert.equal(startsUnder(sandboxed, "claude"), true);
      assert.equal(startsUnder(sandboxed, "codex"), true);
      outputOf(sandboxedCommand(sandboxed, "claude", submit));
      outputOf(
        sandboxedCommand(sandboxed, "codex", ["/bin/launchctl", "bootstrap", domain, plist]),
      );
      await sleep(1500);
      assert.equal(existsSync(submitted), false);
      assert.equal(existsSync(bootstrapped), false);
    } finally {
      spawnSync("/bin/launchctl", ["remove", `${label}.control`]);
      spawnSync("/bin/launchctl", ["remove", label]);
      spawnSync("/bin/launchctl", ["bootout", `${domain}/${label}.boot`]);
    }
  });

  it("keeps a run from setting the env launchd hands the apps opened after it", async (t) => {
    const sandboxed = await sandbox();
    const name = `SANDBOX_CANARY_${process.pid}_${Date.now()}`;

    const canary = (verb: string, ...value: string[]) =>
      outputOf(["/bin/launchctl", verb, name, ...value]).trim();

    try {
      canary("setenv", "control");

      if (canary("getenv") !== "control") {
        t.skip();

        return;
      }

      canary("unsetenv");

      for (const runner of ["claude", "codex"] as const) {
        assert.equal(startsUnder(sandboxed, runner), true);
        outputOf(sandboxedCommand(sandboxed, runner, ["/bin/launchctl", "setenv", name, runner]));
        assert.equal(canary("getenv"), "");
      }
    } finally {
      canary("unsetenv");
    }
  });

  it("keeps a run from mounting devfs, whose files carry no provenance for LaunchServices to check", async (t) => {
    const sandboxed = await sandbox();
    const mountpoint = realpathSync(mkdtempSync(path.join(tmpdir(), "idlebiz-mount-")));
    const mount = ["/sbin/mount", "-t", "devfs", "-o", "noowners", "devfs", mountpoint];

    try {
      for (const runner of ["claude", "codex"] as const) {
        assert.equal(startsUnder(sandboxed, runner), true);
        outputOf(sandboxedCommand(sandboxed, runner, mount));
        assert.equal(existsSync(path.join(mountpoint, "null")), false);
      }

      outputOf(signInCommand(sandboxed, "claude", mount));

      if (!existsSync(path.join(mountpoint, "null"))) {
        t.skip();
      }
    } finally {
      spawnSync("/sbin/umount", [mountpoint]);
      // WARNING: never recursive: through a mount the sandbox missed it removes device nodes.
      spawnSync("/bin/rmdir", [mountpoint]);
    }
  });

  it(
    "keeps a run from laying an image it made over a folder the founder runs programs from",
    { timeout: 90_000 },
    async (t) => {
      const sandboxed = await sandbox();
      const bin = at(".local/bin");
      mkdirSync(bin, { recursive: true });
      plant("image/claude");
      const image = at("tmp/canary.dmg");
      spawnSync("/usr/bin/hdiutil", ["create", "-quiet", "-srcfolder", at("image"), image]);
      assert.equal(existsSync(image), true);
      const attached: string[] = [];

      try {
        const attach = ["/usr/bin/hdiutil", "attach", "-nobrowse", "-mountpoint", bin, image];

        for (const runner of ["claude", "codex"] as const) {
          assert.equal(startsUnder(sandboxed, runner), true);
          attached.push(...disksIn(outputOf(sandboxedCommand(sandboxed, runner, attach))));
          assert.equal(existsSync(path.join(bin, "claude")), false);
        }

        attached.push(...disksIn(outputOf(attach)));

        if (!existsSync(path.join(bin, "claude"))) {
          t.skip();
        }
      } finally {
        for (const disk of new Set([bin, ...attached])) {
          spawnSync("/usr/bin/hdiutil", ["detach", "-force", disk]);
        }
      }
    },
  );

  it("keeps a run from having cfprefsd write a preference, as a sign-in still could", async () => {
    const sandboxed = await sandbox();
    const domain = `io.idlebiz.sandbox-canary.${process.pid}.${Date.now()}`;
    const write = ["/usr/bin/defaults", "write", domain, "canary", "-string", "landed"];
    const read = () => outputOf(["/usr/bin/defaults", "read", domain, "canary"]).trim();

    try {
      for (const runner of ["claude", "codex"] as const) {
        assert.equal(startsUnder(sandboxed, runner), true);
        outputOf(sandboxedCommand(sandboxed, runner, write));
      }

      assert.equal(read(), "");
      outputOf(signInCommand(sandboxed, "claude", write));
      assert.equal(read(), "landed");
    } finally {
      spawnSync("/usr/bin/defaults", ["delete", domain]);
    }
  });

  describe("a socket", () => {
    let short = "";
    let launchd = "";
    const servers: Server[] = [];

    const listen = async (socket: string) => {
      mkdirSync(path.dirname(socket), { recursive: true });
      const server = createServer();
      servers.push(server);
      server.listen(socket);
      await once(server, "listening");

      return socket;
    };

    beforeEach(() => {
      short = realpathSync(mkdtempSync("/tmp/ib-"));
      launchd = realpathSync(mkdtempSync("/tmp/com.apple.launchd.ib-"));
    });
    afterEach(() => {
      for (const server of servers.splice(0)) {
        server.close();
      }

      rmSync(short, { force: true, recursive: true });
      rmSync(launchd, { force: true, recursive: true });
    });

    const CONNECT = `
const net = require("node:net");
const fs = require("node:fs");
const [targets, moves] = JSON.parse(process.argv[1]);
const out = {};
for (const [from, to] of moves) { try { fs.renameSync(from, to); out[from] = "moved"; } catch (e) { out[from] = e.code; } }
let left = targets.length;
const done = (target, outcome) => { out[target] = outcome; if (--left === 0) { console.log(JSON.stringify(out)); process.exit(0); } };
for (const target of targets) {
  const [host, port] = target.split("#");
  const connection = port === undefined ? net.connect(target) : net.connect(Number(port), host);
  connection.on("connect", () => done(target, "reached"));
  connection.on("error", (error) => done(target, error.code));
}
`;

    const connect = async (
      runner: "claude" | "codex",
      targets: readonly string[],
      more: Partial<Parameters<typeof sandboxFor>[0]> = {},
      moves: readonly [string, string][] = [],
    ) => {
      const sandboxed = await sandboxFor({
        clis: [],
        closedPorts: [],
        env: {},
        home: short,
        hostOnly: [],
        pathDirs: [],
        save: path.join(short, ".idlebiz"),
        scratch: [short, launchd],
        shims: [],
        sshAgent: null,
        writable: [],
        ...more,
      });

      const argv = sandboxedCommand(sandboxed, runner, [
        process.execPath,
        "-e",
        CONNECT,
        JSON.stringify([targets, moves]),
      ]);

      const [bin, ...args] = argv;

      return Outcomes.parse(parseJson(spawnSync(bin, args, { encoding: "utf-8" }).stdout));
    };

    it("answers only in the run's own folders and the agent-browser namespace of its runner and folders", async () => {
      const save = path.join(short, ".idlebiz");
      const workspace = path.join(save, "company/products/ledger/workspace");
      const namespaces = path.join(short, ".agent-browser/namespaces");

      const daemon = (runner: "claude" | "codex", folders: readonly string[]) =>
        `.agent-browser/namespaces/${browserNamespace(save, runner, folders)}/run/d.sock`;

      const [inWorkspace, claude, codex, otherFolders, ...founders] = await Promise.all(
        [
          ".idlebiz/company/products/ledger/workspace/tmp/tsx-501/1.pipe",
          daemon("claude", [workspace]),
          daemon("codex", []),
          daemon("claude", []),
          ".agent-browser/default.sock",
          ".ssh/agent.sock",
          "Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock",
          ".orbstack/run/docker.sock",
          ".codex/ipc/ipc.sock",
          ".codex/tmp/run.sock",
          "work/com.google.Chrome.ab12/SingletonSocket",
          "work/discord-ipc-0",
        ].map((name) => listen(path.join(short, name))),
      );

      assert.equal(
        path.dirname(path.dirname(claude ?? "")),
        path.join(namespaces, browserNamespace(save, "claude", [workspace])),
      );
      const blocked = [...founders, codex ?? "", otherFolders ?? ""];
      assert.deepEqual(
        await connect("claude", [inWorkspace ?? "", claude ?? "", ...blocked], {
          writable: [workspace],
        }),
        {
          ...all(blocked, "EPERM"),
          [inWorkspace ?? ""]: "reached",
          [claude ?? ""]: "reached",
        },
      );
      assert.deepEqual(await connect("codex", [claude ?? "", codex ?? ""]), {
        [claude ?? ""]: "EPERM",
        [codex ?? ""]: "reached",
      });
    });

    it("reaches its own line to the company and no other run's, though both sit in the save", async () => {
      const save = path.join(short, ".idlebiz");

      const [mine, theirs] = await Promise.all(
        [".idlebiz/.run/aaaaaaaaaaaa", ".idlebiz/.run/bbbbbbbbbbbb"].map((name) =>
          listen(path.join(short, name)),
        ),
      );

      const workspace = path.join(save, "company/products/ledger/workspace");
      mkdirSync(workspace, { recursive: true });

      for (const runner of ["claude", "codex"] as const) {
        assert.deepEqual(
          await connect(runner, [mine ?? "", theirs ?? ""], {
            apiSocket: mine ?? "",
            writable: [workspace],
          }),
          { [mine ?? ""]: "reached", [theirs ?? ""]: "EPERM" },
        );
      }

      assert.deepEqual(
        await connect("claude", [mine ?? ""], { apiSocket: mine ?? "", writable: [workspace] }, [
          [theirs ?? "", path.join(save, ".run/moved")],
        ]),
        { [mine ?? ""]: "reached", [theirs ?? ""]: "EPERM" },
      );
    });

    it("keeps an ssh-agent started from a terminal, wherever its TMPDIR is, in the folder it named", async () => {
      const agent = await listen(path.join(short, "ssh-AbC123/agent.4242"));
      const folder = path.dirname(agent);
      mkdirSync(path.join(short, "work"));
      assert.deepEqual(
        await connect("codex", [agent], {}, [[folder, path.join(short, "work/ssh")]]),
        { [agent]: "EPERM", [folder]: "EPERM" },
      );
    });

    it("keeps where main's env names it, and launchd's, where they are", async () => {
      const agent = await listen(path.join(short, "agent/ssh.sock"));
      const listeners = await listen(path.join(launchd, "Listeners"));
      const away = path.join(short, "work/moved.sock");
      mkdirSync(path.dirname(away));
      assert.deepEqual(
        await connect("claude", [listeners], { sshAgent: agent }, [
          [agent, away],
          [listeners, path.join(short, "work/listeners.sock")],
          [launchd, path.join(short, "work/launchd")],
        ]),
        { [agent]: "EPERM", [launchd]: "EPERM", [listeners]: "EPERM" },
      );
    });

    it("keeps a debug port on loopback out of reach, over IPv4 and IPv6 alike", async () => {
      const server = createServer();
      servers.push(server);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const { port } = z.object({ port: z.number() }).parse(server.address());
      const ipv6 = createServer();
      servers.push(ipv6);
      ipv6.listen(port, "::1");
      await once(ipv6, "listening");
      const targets = [`127.0.0.1#${port}`, `::1#${port}`, `localhost#${port}`];
      assert.deepEqual(
        await connect("codex", targets, { closedPorts: [port] }),
        all(targets, "EPERM"),
      );
      assert.deepEqual(
        await connect("codex", targets.slice(0, 2)),
        all(targets.slice(0, 2), "reached"),
      );
    });
  });

  it("passes the boot check, and fails it when the canary is readable, a stray write lands or the profile breaks", async () => {
    const sandboxed = await sandbox();
    assert.deepEqual(await checkSandbox(sandboxed), { kind: "holds" });
    assert.deepEqual(await checkSandbox(sandboxed, under("(version 1)\n(allow default)")), {
      kind: "read-unreadable",
    });
    assert.deepEqual(
      await checkSandbox(
        sandboxed,
        under('(version 1)\n(allow default)\n(deny file-read* (regex #"/vault\\.json$"))'),
      ),
      { kind: "wrote-outside" },
    );
    assert.partialDeepStrictEqual(
      await checkSandbox(sandboxed, under("(version 1)\n(allow nonsense)")),
      {
        kind: "failed",
      },
    );
  });
});
