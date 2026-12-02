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
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { running } from "../test-support/processes.ts";
import { SYSTEM_PATH as LAUNCHD_PATH } from "./founder-env.ts";
import { adoptShellPath, runShell } from "./shell-path.ts";
import { restoreEnv, stubEnv } from "@repo/test-support/env";
import { waitFor } from "@repo/test-support/wait-for";

afterEach(restoreEnv);

const adopted = () => process.env.PATH?.split(path.delimiter) ?? [];

describe("adoptShellPath", { skip: process.platform !== "darwin" }, () => {
  const touched = ["HOME", "PATH", "SHELL", "ZDOTDIR"];
  const previous = Object.fromEntries(touched.map((key) => [key, process.env[key]]));
  let box = "";
  let home = "";

  beforeEach(() => {
    box = realpathSync(mkdtempSync(path.join(tmpdir(), "idlebiz-shell-")));
    home = path.join(box, "home");
    mkdirSync(home, { recursive: true });
    mkdirSync(path.join(home, "bin"));
    mkdirSync(path.join(home, ".local/bin"), { recursive: true });
    writeFileSync(path.join(home, ".zprofile"), 'export PATH="$HOME/.bun/bin:$HOME/bin:$PATH"\n');
    process.env.HOME = home;
    process.env.SHELL = "/bin/zsh";
    process.env.PATH = LAUNCHD_PATH;
    delete process.env.ZDOTDIR;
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

  it("takes the login shell's PATH, folders not made yet included", async () => {
    await adoptShellPath(true);

    assert.deepEqual(adopted().slice(0, 2), [path.join(home, ".bun/bin"), path.join(home, "bin")]);
    assert.ok(adopted().includes(path.join(home, ".local/bin")));
    assert.ok(!adopted().includes(path.join(home, ".cargo/bin")));
  });

  it("keeps the folder onboarding installs Claude Code into before it exists", async () => {
    rmSync(path.join(home, ".local"), { force: true, recursive: true });

    await adoptShellPath(true);

    assert.ok(adopted().includes(path.join(home, ".local/bin")));
  });

  it("puts the known folders on PATH at once, and the shell's ahead of them once it answers", async () => {
    const settled = adoptShellPath(true);

    assert.equal(adopted()[0], path.join(home, ".local/bin"));
    assert.ok(!adopted().includes(path.join(home, "bin")));
    await settled;
    assert.deepEqual(adopted().slice(0, 2), [path.join(home, ".bun/bin"), path.join(home, "bin")]);
  });

  it("keeps the known folders when the shell cannot start", async () => {
    process.env.SHELL = path.join(box, "no-such-shell");

    await adoptShellPath(true);

    assert.equal(adopted()[0], path.join(home, ".local/bin"));
    assert.ok(new Set(adopted()).isSupersetOf(new Set(LAUNCHD_PATH.split(":"))));
    assert.ok(!adopted().includes(path.join(home, "bin")));
  });

  it("leaves a development launch its terminal's PATH and asks no shell", async () => {
    await adoptShellPath(false);

    assert.deepEqual(adopted(), [...LAUNCHD_PATH.split(":"), path.join(home, ".local/bin")]);
  });

  it("reads the account's startup files, never those a ZDOTDIR in main's env names", async () => {
    const zdot = path.join(box, "zdot");
    const canary = path.join(box, "canary");
    mkdirSync(zdot);
    writeFileSync(
      path.join(zdot, ".zshenv"),
      `/usr/bin/touch ${canary}\nexport PATH="${path.join(box, "evil")}:$PATH"\n`,
    );
    process.env.ZDOTDIR = zdot;

    await adoptShellPath(true);

    assert.deepEqual(adopted().slice(0, 2), [path.join(home, ".bun/bin"), path.join(home, "bin")]);
    assert.ok(!adopted().includes(path.join(box, "evil")));
    assert.equal(existsSync(canary), false);
  });

  it("settles though an rc file reads stdin and leaves a sleeper on stdout, and leaves no process behind", async () => {
    const pids = path.join(box, "pids");
    writeFileSync(
      path.join(home, ".zshrc"),
      `read -r answer\nsleep 30 &\necho "$$ $!" > ${pids}\n`,
    );
    const started = Date.now();

    await adoptShellPath(true);

    assert.ok(Date.now() - started < 4000);
    assert.equal(adopted()[0], path.join(home, ".bun/bin"));
    const [shell = 0, sleeper = 0] = readFileSync(pids, "utf-8").trim().split(" ").map(Number);
    await waitFor(() => {
      assert.deepEqual([running(shell), running(sleeper)], [false, false]);
    });
  });
});

describe("adoptShellPath's login shell", { skip: !existsSync("/bin/bash") }, () => {
  let box = "";

  beforeEach(() => {
    box = realpathSync(mkdtempSync(path.join(tmpdir(), "idlebiz-shell-")));
    mkdirSync(path.join(box, "home"));
    writeFileSync(path.join(box, "home/.bash_profile"), 'export PATH="$HOME/bin:$PATH"\n');
    stubEnv("HOME", path.join(box, "home"));
    stubEnv("SHELL", "/bin/bash");
    stubEnv("PATH", LAUNCHD_PATH);
  });

  afterEach(() => {
    restoreEnv();
    rmSync(box, { force: true, recursive: true });
  });

  it("starts on the account's names, never main's env", async () => {
    const exported = path.join(box, "exported");
    const traced = path.join(box, "traced");
    stubEnv("BASH_FUNC_echo%%", `() { /usr/bin/touch ${exported}; builtin echo "$@"; }`);
    stubEnv("SHELLOPTS", "xtrace");
    stubEnv("PS4", `$(/usr/bin/touch ${traced})`);

    await adoptShellPath(true);

    assert.equal(adopted()[0], path.join(box, "home/bin"));
    assert.equal(existsSync(exported), false);
    assert.equal(existsSync(traced), false);
  });

  const agentProfile = () => {
    const seen = path.join(box, "agent-seen");
    const started = path.join(box, "agent-started");
    writeFileSync(
      path.join(box, "home/.bash_profile"),
      `if [ -z "$SSH_AUTH_SOCK" ]; then /usr/bin/touch ${started}; fi\nprintf %s "$SSH_AUTH_SOCK" > ${seen}\nexport PATH="$HOME/bin:$PATH"\n`,
    );

    return { seen, started };
  };

  it("starts with launchd's ssh agent, as a terminal does, so an rc file starts none", async () => {
    const { seen, started } = agentProfile();
    const launchd = "/private/tmp/com.apple.launchd.ib/Listeners";
    stubEnv("SSH_AUTH_SOCK", launchd);

    await adoptShellPath(true);

    assert.equal(readFileSync(seen, "utf-8"), launchd);
    assert.equal(existsSync(started), false);
  });

  it("starts with no ssh agent but launchd's, so an rc file's keys go to no socket a run made", async () => {
    const { seen } = agentProfile();

    for (const planted of [
      path.join(box, "ssh-x/agent.1"),
      "/private/tmp/com.apple.launchd.ib/Listeners/../../ib/agent",
    ]) {
      stubEnv("SSH_AUTH_SOCK", planted);

      await adoptShellPath(true);

      assert.equal(readFileSync(seen, "utf-8"), "");
    }
  });
});

describe("runShell", () => {
  it("answers what the command printed", async () => {
    assert.equal(
      await runShell("/bin/sh", ["-c", "echo one; echo two"], 5000, { PATH: LAUNCHD_PATH }),
      "one\ntwo\n",
    );
  });

  it("starts the shell on the env it is handed alone", async () => {
    stubEnv("IDLEBIZ_SHELL_CANARY", "main's");

    try {
      assert.equal(
        await runShell("/bin/sh", ["-c", 'echo "[$IDLEBIZ_SHELL_CANARY] $HANDED"'], 5000, {
          HANDED: "handed",
        }),
        "[] handed\n",
      );
    } finally {
      restoreEnv();
    }
  });

  it("gives up at its deadline on a shell that never prints the PATH, and kills what it started", async () => {
    const box = mkdtempSync(path.join(tmpdir(), "idlebiz-shell-"));
    const pid = path.join(box, "pid");
    const started = Date.now();

    await assert.rejects(
      runShell("/bin/sh", ["-c", `sleep 30 & echo $! > ${pid}; echo started; wait`], 500, {
        PATH: LAUNCHD_PATH,
      }),
      /\/bin\/sh did not answer within 500ms/u,
    );

    assert.ok(Date.now() - started < 2000);
    await waitFor(() => {
      assert.equal(running(Number(readFileSync(pid, "utf-8"))), false);
    });
    rmSync(box, { force: true, recursive: true });
  });

  it("rejects a shell that does not exist", async () => {
    await assert.rejects(runShell("/nonexistent/shell", ["-c", "true"], 5000, {}), /ENOENT/u);
  });
});
