import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { startPageServer } from "../page-server.ts";
import { RefusalError } from "../refusal.ts";
import { tempSave } from "../test-support/save.ts";
import { sandboxOf, sandboxRuns } from "./sandbox.ts";

const root = tempSave();

const onMac = process.platform === "darwin";

describe("sandboxRuns", { skip: !onMac }, () => {
  let box = "";
  const touched = ["HOME", "PATH", "CLAUDE_BIN", "CODEX_BIN", "CLAUDE_CONFIG_DIR", "CODEX_HOME"];
  const previous = Object.fromEntries(touched.map((key) => [key, process.env[key]]));
  beforeEach(() => {
    box = realpathSync(mkdtempSync(path.join(tmpdir(), "idlebiz-home-")));
    process.env.PATH = path.join(box, "no-bin");
    process.env.HOME = path.join(box, "home");
    mkdirSync(path.join(box, "home"));

    for (const key of ["CLAUDE_BIN", "CODEX_BIN", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) {
      // oxlint-disable-next-line typescript/no-dynamic-delete -- process.env stringifies an assigned undefined; delete is the only unset
      delete process.env[key];
    }
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        // oxlint-disable-next-line typescript/no-dynamic-delete -- process.env stringifies an assigned undefined; delete is the only unset
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }

    rmSync(box, { force: true, recursive: true });
  });

  it("sandboxes this machine's runs with its home, its temp folders and the save, each where it resolves", async () => {
    const home = path.join(box, "home");
    mkdirSync(path.join(box, "dotfiles/claude"), { recursive: true });
    symlinkSync(path.join(box, "dotfiles/claude"), path.join(home, ".claude"));
    assert.deepEqual(await sandboxRuns(), { kind: "sandboxed" });
    const sandbox = await sandboxOf([path.join(root, "company/products/ledger/workspace")]);
    assert.deepEqual(sandbox.runners.claude.home, [
      { match: "subpath", path: path.join(home, ".claude") },
      { match: "subpath", path: path.join(box, "dotfiles/claude") },
    ]);
    assert.ok(
      sandbox.runners.claude.state.some((item) =>
        isDeepStrictEqual(item, {
          match: "subpath",
          path: path.join(box, "dotfiles/claude/sessions"),
        }),
      ),
    );
    assert.deepEqual(sandbox.runners.claude.account, [
      { match: "prefix", path: path.join(home, ".claude/.claude.json") },
      { match: "prefix", path: path.join(box, "dotfiles/claude/.claude.json") },
      { match: "prefix", path: path.join(home, ".claude.json") },
    ]);
    assert.ok(
      sandbox.unreadable.some((item) =>
        isDeepStrictEqual(item, {
          match: "prefix",
          path: path.join(realpathSync(root), "vault.json"),
        }),
      ),
    );

    for (const folder of [
      { match: "subpath", path: "/private/tmp" },
      { match: "subpath", path: realpathSync(tmpdir()) },
    ]) {
      assert.ok(sandbox.scratch.some((item) => isDeepStrictEqual(item, folder)));
    }

    assert.deepEqual(sandbox.writable, [
      {
        match: "subpath",
        path: path.join(realpathSync(root), "company/products/ledger/workspace"),
      },
    ]);
    assert.deepEqual(sandbox.skillFolders, [
      {
        match: "subpath",
        path: path.join(realpathSync(root), "company/products/ledger/workspace/.agents"),
      },
    ]);
    assert.deepEqual(sandbox.runners.codex.personal, [
      { match: "subpath", path: path.join(home, ".codex/skills") },
      { match: "subpath", path: path.join(home, ".codex/AGENTS.md") },
      { match: "subpath", path: path.join(home, ".codex/AGENTS.override.md") },
      { match: "subpath", path: path.join(home, ".codex/memories") },
      { match: "subpath", path: path.join(home, ".agents/skills") },
    ]);
    assert.deepEqual(sandbox.runners.claude.personal, []);
    assert.deepEqual(sandbox.runners.codex.absent, [
      { match: "subpath", path: path.join(home, ".codex/rules") },
    ]);
    assert.deepEqual(sandbox.runners.claude.absent, []);
    assert.deepEqual(sandbox.closedPorts, [9222, 9229, 31_100]);

    for (const socket of [
      "/private/tmp/cc-socks",
      "/private/tmp/codex-browser-use",
      "/private/tmp/com.openai.sky.CUAService",
    ]) {
      assert.ok(
        sandbox.sockets.some((item) => isDeepStrictEqual(item, { match: "subpath", path: socket })),
      );
    }
  });

  it("refuses a run whose folder lies outside the save in words the founder reads", async () => {
    const elsewhere = path.join(box, "elsewhere");
    await assert.rejects(
      sandboxOf([elsewhere]),
      new RefusalError(
        `${elsewhere} is no folder inside the save, so IdleBiz starts no run that writes it.`,
      ),
    );
  });

  it("closes the port main serves the window's page on, while it answers", async () => {
    const page = await startPageServer({
      handleRpc: () => Promise.resolve(false),
      page: { kind: "dev", origin: "http://localhost:1" },
    });

    try {
      const sandbox = await sandboxOf([]);
      assert.deepEqual(sandbox.closedPorts, [9222, 9229, 31_100, page.port]);
    } finally {
      await page.stop();
    }

    const after = await sandboxOf([]);
    assert.deepEqual(after.closedPorts, [9222, 9229, 31_100]);
  });

  it("finds a runner's home where the founder moved it, and keeps the one in HOME theirs", async () => {
    const moved = path.join(box, "codex-home");
    process.env.CODEX_HOME = moved;
    const sandbox = await sandboxOf([]);
    assert.deepEqual(sandbox.runners.codex.home, [
      { match: "subpath", path: moved },
      { match: "subpath", path: path.join(box, "home", ".codex") },
    ]);
    assert.ok(
      sandbox.runners.codex.state.some((item) =>
        isDeepStrictEqual(item, {
          match: "prefix",
          path: path.join(moved, "auth.json"),
        }),
      ),
    );
  });

  it("keeps the PATH folders that lie in a folder a run writes, and only those", async () => {
    const shims = path.join(box, "shims");
    mkdirSync(shims);
    process.env.PATH = [shims, "/usr/bin", "node_modules/.bin"].join(path.delimiter);
    const { runsAsFounder } = await sandboxOf([]);
    const kept = new Set(runsAsFounder.map(({ path: at }) => at));
    assert.ok(kept.has(shims));
    assert.ok(kept.has(path.join(realpathSync(tmpdir()), "cmux-cli-shims")));
    assert.ok(!kept.has("/usr/bin"));
    assert.ok(!kept.has("node_modules/.bin"));
  });

  it("resolves the home as it stands each time, so a login linked away since is sandboxed where it leads", async () => {
    const home = path.join(box, "home");
    const away = path.join(box, "external/aws");
    mkdirSync(away, { recursive: true });
    const before = await sandboxOf([]);
    symlinkSync(away, path.join(home, ".aws"));
    const after = await sandboxOf([]);
    assert.ok(
      !before.unreadable.some((item) => isDeepStrictEqual(item, { match: "subpath", path: away })),
    );
    assert.ok(
      after.unreadable.some((item) => isDeepStrictEqual(item, { match: "subpath", path: away })),
    );
  });
});
