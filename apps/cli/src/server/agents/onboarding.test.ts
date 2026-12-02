import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { isDeepStrictEqual } from "node:util";
import type { RunnerProbe } from "@repo/agent-driver/detect";
import type { Argv } from "@repo/agent-driver/registry";
import type { AuthFlowEvent } from "@repo/domain/domain";
import { SYSTEM_PATH } from "../lib/founder-env.ts";
import { running } from "../test-support/processes.ts";
import { CLAUDE_INSTALLER, cancelLogin, startLogin } from "./onboarding.ts";
import { waitFor } from "@repo/test-support/wait-for";
import { restoreEnv, stubEnv } from "@repo/test-support/env";

afterEach(restoreEnv);

const LOGIN_URL = { type: "url", url: "https://claude.test/oauth/authorize" } as const;
const CANCELLED = { message: "Setup cancelled.", type: "error" } as const;

const NEVER_FINISHES = `
const { spawn } = require("node:child_process");
const helper = spawn("sleep", ["600"], { stdio: "ignore" });
process.on("SIGTERM", () => {});
require("node:fs").writeFileSync(process.argv[1], \`\${process.pid} \${helper.pid}\`);
console.log("Opening ${LOGIN_URL.url}");
setInterval(() => {}, 1000);
`;

const signedOutClaude = (argv: Argv) => {
  let authed = false;

  const probe = () =>
    ({
      authed,
      bin: "claude",
      id: "claude",
      installed: true,
      version: "1.0.0",
    }) satisfies RunnerProbe;

  return {
    needsSignIn: (p: RunnerProbe) => p.installed && !p.authed,
    refresh: () => Promise.resolve([probe()]),
    sandboxRefusal: () => Promise.resolve(null),
    sandboxedSignIn: () => Promise.resolve(argv),
    signedInAgain: () => {
      authed = true;
    },
  };
};

const QUICK = { stopGraceMs: 200 };

const neverFinishing = (pids: string) =>
  signedOutClaude([process.execPath, "-e", NEVER_FINISHES, pids]);

const noneInstalled = (installer: Argv) => ({
  ...signedOutClaude([process.execPath, "-e", ""]),
  installer,
  refresh: () =>
    Promise.resolve<RunnerProbe[]>([{ bin: "claude", id: "claude", installed: false }]),
});

const PRINTS_ITS_ENV: Argv = [
  process.execPath,
  "-e",
  'for (const name of Object.keys(process.env)) console.log("env " + name); console.log("PATH is " + (process.env.PATH ?? ""));',
];

const printed = (heard: readonly AuthFlowEvent[]) =>
  heard.flatMap((e) => (e.type === "progress" ? [e.message] : []));

const namesIn = (heard: readonly AuthFlowEvent[]) =>
  printed(heard).flatMap((line) => (line.startsWith("env ") ? [line.slice("env ".length)] : []));

const LAUNCHD_SET = [
  "BASH_ENV",
  "BASH_FUNC_curl%%",
  "BROWSER",
  "CURL_CA_BUNDLE",
  "CURL_HOME",
  "GH_TOKEN",
] as const;

const setByLaunchd = (base: string) => {
  for (const name of LAUNCHD_SET) {
    stubEnv(name, path.join(base, "planted"));
  }
};

const pidsIn = (file: string) => readFileSync(file, "utf-8").split(" ").map(Number);

const goneIn = async (file: string) => {
  await waitFor(
    () => {
      assert.deepEqual(pidsIn(file).filter(running), []);
    },
    { interval: 100, timeout: 5000 },
  );
};

describe("Claude Code's installer", () => {
  it("names each program it runs by its path, reads no .curlrc, and fails with its download", () => {
    const [shell, flag, script = ""] = CLAUDE_INSTALLER;
    assert.deepEqual([shell, flag], ["/bin/bash", "-c"]);
    const [options, pipeline = ""] = script.split(";");
    assert.equal(options, "set -o pipefail");
    const commands = pipeline.split("|").map((command) => command.trim().split(" "));
    assert.deepEqual(
      commands.map(([program]) => program),
      ["/usr/bin/curl", "/bin/bash"],
    );
    assert.equal(commands[0]?.[1], "-q");
  });
});

describe("a CLI's sign-in", () => {
  let base = "";

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), "idlebiz-sign-in-"));
  });

  afterEach(() => {
    cancelLogin(() => {});
    restoreEnv();
    rmSync(base, { force: true, recursive: true });
  });

  it("counts a login that finishes", async () => {
    const heard: AuthFlowEvent[] = [];
    await startLogin(signedOutClaude([process.execPath, "-e", "console.log('Logged in')"]), (e) =>
      heard.push(e),
    );
    assert.ok(
      heard.some((item) => isDeepStrictEqual(item, { message: "Logged in", type: "progress" })),
    );
    assert.deepEqual(heard.at(-1), { type: "done" });
  });

  it("is stopped with what it started when cancelled, and ends in an error that frees the next", async () => {
    const pids = path.join(base, "pids");
    const heard: AuthFlowEvent[] = [];
    const settled = startLogin(neverFinishing(pids), (e) => heard.push(e), QUICK);
    await waitFor(() => {
      assert.ok(heard.some((item) => isDeepStrictEqual(item, LOGIN_URL)));
    });
    assert.equal(pidsIn(pids).every(running), true);

    cancelLogin((e) => heard.push(e));
    await settled;

    assert.deepEqual(heard.at(-1), CANCELLED);
    await goneIn(pids);
    const after: AuthFlowEvent[] = [];
    cancelLogin((e) => after.push(e));
    assert.deepEqual(after, [{ message: "No setup was under way.", type: "error" }]);
  });

  it("ends at once when cancelled while it is still looking for the CLIs", async () => {
    const heard: AuthFlowEvent[] = [];

    const stillLooking = {
      ...signedOutClaude([process.execPath, "-e", ""]),
      refresh: () => Promise.withResolvers<RunnerProbe[]>().promise,
    };

    const started = performance.now();
    const settled = startLogin(stillLooking, (e) => heard.push(e));

    cancelLogin((e) => heard.push(e));
    await settled;

    assert.deepEqual(heard, [CANCELLED]);
    assert.ok(performance.now() - started < 1000);
  });

  it("says it was cancelled when cancelled while it installs a CLI", async () => {
    const heard: AuthFlowEvent[] = [];
    const installing = noneInstalled([process.execPath, "-e", "setInterval(() => {}, 1000)"]);
    const settled = startLogin(installing, (e) => heard.push(e));
    await waitFor(() => {
      assert.ok(
        heard.some((item) =>
          isDeepStrictEqual(item, {
            message: "No coding CLI found — installing Claude Code…",
            type: "progress",
          }),
        ),
      );
    });

    cancelLogin((e) => heard.push(e));
    await settled;

    assert.deepEqual(heard.at(-1), CANCELLED);
  });

  it("installs a CLI on the account's names, the system's PATH and the founder's proxies alone", async () => {
    setByLaunchd(base);
    stubEnv("HOME", base);
    stubEnv("HTTPS_PROXY", "http://proxy.test:3128");
    stubEnv("PATH", `${path.join(base, "bin")}:${SYSTEM_PATH}`);
    const heard: AuthFlowEvent[] = [];

    await startLogin(noneInstalled(PRINTS_ITS_ENV), (e) => heard.push(e));

    assert.ok(new Set(namesIn(heard)).isSupersetOf(new Set(["HOME", "HTTPS_PROXY", "PATH"])));
    assert.deepEqual(
      namesIn(heard).filter((name) => LAUNCHD_SET.some((set) => set === name)),
      [],
    );
    assert.ok(printed(heard).includes(`PATH is ${SYSTEM_PATH}`));
  });

  it("signs a CLI in on the account's names, main's PATH, the proxies and its runner's own settings alone", async () => {
    setByLaunchd(base);
    stubEnv("HOME", base);
    stubEnv("HTTPS_PROXY", "http://proxy.test:3128");
    stubEnv("PATH", `${path.join(base, "bin")}:${SYSTEM_PATH}`);
    stubEnv("CLAUDE_CONFIG_DIR", path.join(base, "claude"));
    stubEnv("ANTHROPIC_MODEL", "opus");
    stubEnv("CODEX_HOME", path.join(base, "codex"));
    const heard: AuthFlowEvent[] = [];

    await startLogin(signedOutClaude(PRINTS_ITS_ENV), (e) => heard.push(e));

    assert.ok(
      new Set(namesIn(heard)).isSupersetOf(
        new Set(["ANTHROPIC_MODEL", "CLAUDE_CONFIG_DIR", "HOME", "HTTPS_PROXY", "PATH"]),
      ),
    );
    assert.ok(!namesIn(heard).includes("CODEX_HOME"));
    assert.deepEqual(
      namesIn(heard).filter((name) => LAUNCHD_SET.some((set) => set === name)),
      [],
    );
    assert.ok(printed(heard).includes(`PATH is ${path.join(base, "bin")}:${SYSTEM_PATH}`));
  });

  it("is stopped with what it started once its time is up, and says so", async () => {
    const pids = path.join(base, "pids");
    const heard: AuthFlowEvent[] = [];
    await startLogin(neverFinishing(pids), (e) => heard.push(e), { ...QUICK, deadlineMs: 1500 });

    assert.ok(heard.some((item) => isDeepStrictEqual(item, LOGIN_URL)));
    assert.deepEqual(heard.at(-1), {
      message: "The sign-in to Claude Code timed out — sign in again.",
      type: "error",
    });
    await goneIn(pids);
  });

  it("gives way to a retry, which stops it and speaks for both", async () => {
    const first = path.join(base, "first");
    const second = path.join(base, "second");
    const heardFirst: AuthFlowEvent[] = [];
    const heardSecond: AuthFlowEvent[] = [];
    const firstSettled = startLogin(neverFinishing(first), (e) => heardFirst.push(e), QUICK);
    await waitFor(() => {
      assert.ok(heardFirst.some((item) => isDeepStrictEqual(item, LOGIN_URL)));
    });

    const secondSettled = startLogin(neverFinishing(second), (e) => heardSecond.push(e), QUICK);
    await firstSettled;
    assert.deepEqual(heardFirst.at(-1), LOGIN_URL);
    await waitFor(() => {
      assert.ok(heardSecond.some((item) => isDeepStrictEqual(item, LOGIN_URL)));
    });
    await goneIn(first);
    assert.equal(pidsIn(second).every(running), true);

    cancelLogin((e) => heardSecond.push(e));
    await secondSettled;
    assert.deepEqual(heardSecond.at(-1), CANCELLED);
    await goneIn(second);
  });
});
