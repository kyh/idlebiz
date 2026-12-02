import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { waitFor } from "@repo/test-support/wait-for";

const checkout = mkdtempSync(path.join(tmpdir(), "idlebiz-devkill-"));
const script = path.join(checkout, "apps/desktop/scripts/devkill.sh");

mkdirSync(path.dirname(script), { recursive: true });

copyFileSync(path.join(import.meta.dirname, "devkill.sh"), script);

const shell = `${checkout}/apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron ${checkout}/apps/desktop`;
const main = path.join(checkout, "apps/cli/dist/index.js");

const started: ChildProcess[] = [];

const alive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

after(() => {
  for (const child of started) {
    child.kill("SIGKILL");
  }

  rmSync(checkout, { force: true, recursive: true });
});

const standIn = async (argv: string, program = "sleep 60") => {
  const child = spawn("bash", ["-c", `exec -a "$0" ${program}`, argv], {
    stdio: ["ignore", "pipe", "ignore"],
  });

  started.push(child);
  await once(child, "spawn");

  return child;
};

const exited = async (child: ChildProcess) => {
  if (alive(child)) {
    await once(child, "exit");
  }
};

const devkill = async () => {
  await once(spawn("bash", [script], { stdio: "ignore" }), "close");
};

describe("devkill", () => {
  it("stops the dev session's shell and leaves a main it did not start running", async () => {
    const dev = await standIn(shell);
    const other = await standIn(`node ${main} serve`);

    await devkill();
    await exited(dev);

    assert.equal(alive(dev), false);
    assert.equal(alive(other), true);
  });

  it("stops what the dev supervisor started, whatever its command line", async () => {
    const helper = path.join(checkout, "helper-pid");

    const supervisor = await standIn(
      `node ${checkout}/apps/desktop/scripts/dev.ts`,
      `bash -c "sleep 60 & echo \\$! > ${helper}; echo ready; wait"`,
    );

    if (supervisor.stdout) {
      await once(supervisor.stdout, "data");
    }

    const pid = Number(readFileSync(helper, "utf-8"));

    await devkill();
    await exited(supervisor);

    assert.equal(alive(supervisor), false);
    await waitFor(() => {
      assert.throws(() => process.kill(pid, 0));
    });
  });
});
