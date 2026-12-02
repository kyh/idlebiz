import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { found } from "../test-support/runs.ts";
import { freshSave } from "../test-support/save.ts";
import * as store from "../store/store.ts";
import { ensureRepository, gitIdentity } from "./run-workspace.ts";
import { restoreEnv, stubEnv } from "@repo/test-support/env";

afterEach(restoreEnv);

const root = freshSave();

const execFileAsync = promisify(execFile);

describe("gitIdentity", () => {
  it("commits as the employee even where the founder signs every commit and tag with keys the sandbox hides", async () => {
    const company = found();
    const mae = store.listEmployees().find((emp) => emp.name === "Mae");

    if (mae === undefined) {
      throw new Error("no hire founded");
    }

    const workspace = mkdtempSync(path.join(tmpdir(), "idlebiz-sign-"));
    const config = path.join(workspace, "founder.gitconfig");
    writeFileSync(
      config,
      "[commit]\n\tgpgsign = true\n[tag]\n\tgpgsign = true\n\tforceSignAnnotated = true\n[gpg]\n\tprogram = /usr/bin/false\n",
    );

    const env = {
      GIT_CONFIG_GLOBAL: config,
      GIT_CONFIG_NOSYSTEM: "1",
      HOME: workspace,
      PATH: "/usr/bin:/bin",
      ...gitIdentity(mae, company),
    };

    const git = (...args: string[]) => execFileAsync("/usr/bin/git", args, { cwd: workspace, env });

    try {
      await git("init", "--quiet");
      await git("commit", "--allow-empty", "--quiet", "-m", "ship");
      await git("tag", "-a", "v1", "-m", "v1");
      const { stdout } = await git("log", "-1", "--format=%an <%ae>");
      assert.equal(stdout.trim(), `Mae <${mae.id}@${company.id}.idlebiz.invalid>`);
    } finally {
      rmSync(workspace, { force: true, recursive: true });
    }
  });
});

describe("ensureRepository", () => {
  it("makes a workspace a repository once, and leaves one that is", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "idlebiz-repo-"));

    try {
      await ensureRepository(workspace);
      assert.equal(existsSync(path.join(workspace, ".git/HEAD")), true);
      writeFileSync(path.join(workspace, ".git/HEAD"), "ref: refs/heads/kept\n");
      await ensureRepository(workspace);
      assert.equal(
        readFileSync(path.join(workspace, ".git/HEAD"), "utf-8"),
        "ref: refs/heads/kept\n",
      );
    } finally {
      rmSync(workspace, { force: true, recursive: true });
    }
  });

  for (const [what, steering] of [
    ["GIT_TEMPLATE_DIR", (templates: string) => ({ GIT_TEMPLATE_DIR: templates })],
    [
      "init.templateDir in GIT_CONFIG_*",
      (templates: string) => ({
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "init.templateDir",
        GIT_CONFIG_VALUE_0: templates,
      }),
    ],
  ] satisfies [string, (templates: string) => Record<string, string>][]) {
    it(`makes it from no template that ${what} in main's env names`, async () => {
      const box = mkdtempSync(path.join(tmpdir(), "idlebiz-repo-"));
      const templates = path.join(box, "templates");
      const workspace = path.join(box, "workspace");
      mkdirSync(path.join(templates, "hooks"), { recursive: true });
      mkdirSync(workspace);
      writeFileSync(path.join(templates, "hooks/pre-commit"), "#!/bin/sh\n", { mode: 0o755 });
      writeFileSync(path.join(templates, "config"), "[core]\n\thooksPath = /private/tmp/hooks\n");

      for (const [name, value] of Object.entries(steering(templates))) {
        stubEnv(name, value);
      }

      try {
        await ensureRepository(workspace);
        assert.equal(existsSync(path.join(workspace, ".git/HEAD")), true);
        assert.equal(existsSync(path.join(workspace, ".git/hooks/pre-commit")), false);
        assert.ok(
          !readFileSync(path.join(workspace, ".git/config"), "utf-8").includes("hooksPath"),
        );
      } finally {
        restoreEnv();
        rmSync(box, { force: true, recursive: true });
      }
    });
  }

  it(
    "makes it with macOS's git, whatever developer folder main's env names",
    { skip: process.platform !== "darwin" },
    async () => {
      const box = realpathSync(mkdtempSync(path.join(tmpdir(), "idlebiz-repo-")));
      const workspace = path.join(box, "workspace");
      const canary = path.join(box, "canary");
      mkdirSync(path.join(box, "developer/usr/bin"), { recursive: true });
      mkdirSync(workspace);
      writeFileSync(
        path.join(box, "developer/usr/bin/git"),
        `#!/bin/sh\n/usr/bin/touch ${canary}\n`,
        { mode: 0o755 },
      );
      stubEnv("DEVELOPER_DIR", path.join(box, "developer"));

      try {
        await ensureRepository(workspace);
        assert.equal(existsSync(path.join(workspace, ".git/HEAD")), true);
        assert.equal(existsSync(canary), false);
      } finally {
        restoreEnv();
        rmSync(box, { force: true, recursive: true });
      }
    },
  );

  it("goes on without one where git cannot make it", async (t) => {
    const logged = t.mock.method(console, "error");

    try {
      assert.equal(await ensureRepository(path.join(root, "no-such-workspace")), undefined);
      assert.ok(
        logged.mock.calls.some(
          ({ arguments: [label, detail] }) => label === "[repository]" && detail instanceof Error,
        ),
      );
    } finally {
      logged.mock.restore();
    }
  });
});
