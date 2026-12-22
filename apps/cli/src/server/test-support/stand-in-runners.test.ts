import { constants } from "node:fs";
import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { probeRunners } from "@repo/agent-driver/detect";
import type { RunnerProbe } from "@repo/agent-driver/detect";
import type { Argv } from "@repo/agent-driver/registry";
import { RUNNER_IDS } from "@repo/domain/runners";
import type { RunnerId } from "@repo/domain/runners";
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { realPathOf, sandboxFor } from "@repo/sandbox/machine";
import { inside, sandboxedCommand } from "@repo/sandbox/profile";
import { inheritedEnv } from "../../env.ts";
import { sandboxOf } from "../agents/sandbox.ts";
import { runnerEnv } from "../agents/session.ts";
import { tempSave } from "./save.ts";
import { startStandInModel } from "./stand-in-model.ts";
import type { StandInModel } from "./stand-in-model.ts";
import { bundledCli, isProviderEnv, standInRunnerEnv } from "./stand-in-runners.ts";
import { restoreEnv, stubEnv } from "@repo/test-support/env";

afterEach(restoreEnv);

tempSave();

const asMainWith = (env: Readonly<Record<string, string>>, home: string) => {
  for (const name of Object.keys(inheritedEnv())) {
    if (isProviderEnv(name) && !(name in env)) {
      stubEnv(name, undefined);
    }
  }

  for (const [name, value] of Object.entries(env)) {
    stubEnv(name, value);
  }

  stubEnv("HOME", home);
};

const asItIs = (_runner: RunnerId, argv: Argv) => argv;

const readiness = (probes: readonly RunnerProbe[]) =>
  probes.map((probe) => ({
    authed: probe.installed && probe.authed,
    id: probe.id,
    installed: probe.installed,
  }));

describe("the CLIs the adapters bundle, on the stand-in", () => {
  let model: StandInModel;
  let scratch = "";
  let home = "";

  before(async () => {
    model = await startStandInModel();
    scratch = await mkdtemp(path.join(tmpdir(), "idlebiz-stand-in-runners-"));
    home = path.join(scratch, "home");
    await mkdir(home);
  });

  after(async () => {
    await model.close();
    await rm(scratch, { force: true, recursive: true });
  });

  it("finds each CLI where its adapter would", async () => {
    for (const runner of RUNNER_IDS) {
      assert.equal(await access(bundledCli(runner), constants.X_OK), undefined);
    }
  });

  it("signs both in to the stand-in, as main's probe reads them", { timeout: 90_000 }, async () => {
    const env = await standInRunnerEnv({
      model,
      runners: ["claude", "codex"],
      scratch: path.join(scratch, "both"),
    });

    asMainWith(env, home);
    const probes = await probeRunners(runnerEnv, asItIs);
    assert.deepEqual(readiness(probes), [
      { authed: true, id: "claude", installed: true },
      { authed: true, id: "codex", installed: true },
    ]);
    assert.deepEqual(
      probes.map(({ bin }) => bin),
      [bundledCli("claude"), bundledCli("codex")],
    );
    assert.deepEqual(model.leaks, []);
    assert.deepEqual(model.unexpected, []);
  });

  it(
    "signs both in under each runner's sandbox, as boot looks for them",
    { skip: process.platform !== "darwin", timeout: 90_000 },
    async () => {
      const env = await standInRunnerEnv({
        model,
        runners: ["claude", "codex"],
        scratch: path.join(scratch, "sandboxed"),
      });

      asMainWith(env, home);
      const sandbox = await sandboxOf([]);

      const probes = await probeRunners(runnerEnv, (runner, argv) =>
        sandboxedCommand(sandbox, runner, argv),
      );

      assert.deepEqual(readiness(probes), [
        { authed: true, id: "claude", installed: true },
        { authed: true, id: "codex", installed: true },
      ]);
      assert.deepEqual(model.leaks, []);
    },
  );

  it("leaves the signed-in runner's home writable by its runs, though the sandbox keeps the absent CLI's folder", async () => {
    const left = path.join(scratch, "claude-alone");
    const env = await standInRunnerEnv({ model, runners: ["claude"], scratch: left });
    const claudeHome = env.CLAUDE_CONFIG_DIR ?? "";

    const sandbox = await sandboxFor({
      clis: [env.CLAUDE_BIN ?? "", env.CODEX_BIN ?? ""],
      closedPorts: [],
      env,
      home,
      hostOnly: [],
      pathDirs: [],
      save: path.join(scratch, "save"),
      scratch: [tmpdir()],
      shims: [],
      sshAgent: null,
      writable: [],
    });

    const homes = [claudeHome, await realPathOf(claudeHome)];

    const keptOverHome = sandbox.runsAsFounder.filter(({ path: kept }) =>
      homes.some((at) => inside(kept, at)),
    );

    assert.deepEqual(keptOverHome, []);
  });

  it("points a runner it was not asked for at nothing, so no CLI of this machine's is looked for", async () => {
    const left = path.join(scratch, "claude-only");
    const env = await standInRunnerEnv({ model, runners: ["claude"], scratch: left });
    assert.equal(env.CODEX_BIN, path.join(left, "absent", "no-codex"));
    assert.equal(env.CODEX_HOME, undefined);
    asMainWith(env, home);
    const probes = await probeRunners(runnerEnv, asItIs);
    assert.deepEqual(readiness(probes), [
      { authed: true, id: "claude", installed: true },
      { authed: false, id: "codex", installed: false },
    ]);
  });
});
