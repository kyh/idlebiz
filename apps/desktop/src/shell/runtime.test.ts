import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SYSTEM_PATH,
  accountOf,
  logsDir,
  mainEnv,
  resolveRuntime,
  rootArg,
  rootDir,
} from "./runtime.ts";
import type { Packaged } from "./runtime.ts";

const LAUNCHD_SET = [
  "IDLEBIZ_ROOT_DIR",
  "IDLEBIZ_COUNT_TEST_MONEY",
  "IDLEBIZ_WHOP_SANDBOX",
  "IDLEBIZ_STAND_IN",
  "CLAUDE_BIN",
  "CODEX_BIN",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_BEDROCK_BASE_URL",
  "OPENAI_BASE_URL",
  "SSL_CERT_FILE",
  "CURL_CA_BUNDLE",
  "CODEX_CA_CERTIFICATE",
  "TMPDIR",
  "TMP",
  "TEMP",
] as const;

const each = (names: readonly string[]) => Object.fromEntries(names.map((name) => [name, "x"]));

const kai = (temp: string | null, root: string | null): Packaged => ({
  account: { home: "/Users/kai", name: "kai", shell: "/bin/zsh", temp },
  root,
});

describe("main's environment", () => {
  it("drops what loads into node, and keeps a terminal's env whole but for it", () => {
    const env = mainEnv(
      each([
        "NODE_OPTIONS",
        "NODE_PATH",
        "NODE_ENV",
        "OPENSSL_CONF",
        "OPENSSL_MODULES",
        "HOME",
        "PATH",
        "IDLEBIZ_ROOT_DIR",
        "CLAUDE_BIN",
        "CODEX_HOME",
        "ZDOTDIR",
        "BASH_ENV",
        "SSL_CERT_FILE",
        "TMPDIR",
        "ANTHROPIC_BASE_URL",
      ]),
      null,
    );

    assert.deepEqual(Object.keys(env).toSorted(), [
      "ANTHROPIC_BASE_URL",
      "BASH_ENV",
      "CLAUDE_BIN",
      "CODEX_HOME",
      "HOME",
      "IDLEBIZ_ROOT_DIR",
      "PATH",
      "SSL_CERT_FILE",
      "TMPDIR",
      "ZDOTDIR",
    ]);
  });

  it("takes the founder from the system in a packaged launch", () => {
    const env = mainEnv(
      {
        ...each(LAUNCHD_SET),
        ANTHROPIC_API_KEY: "sk",
        HOME: "/private/tmp/h",
        HTTPS_PROXY: "http://127.0.0.1:8080",
        LOGNAME: "eve",
        NODE_OPTIONS: "--require /private/tmp/r.js",
        OPENSSL_CONF: "/private/tmp/x.cnf",
        PATH: "/private/tmp/p:/usr/bin",
        SHELL: "/private/tmp/s",
        SSH_AUTH_SOCK: "/private/tmp/agent",
        USER: "eve",
      },
      kai("/var/folders/x/T/", "/scratch/save"),
    );

    assert.deepEqual(env, {
      ANTHROPIC_API_KEY: "sk",
      HOME: "/Users/kai",
      HTTPS_PROXY: "http://127.0.0.1:8080",
      IDLEBIZ_ROOT_DIR: "/scratch/save",
      LOGNAME: "kai",
      PATH: SYSTEM_PATH,
      SHELL: "/bin/zsh",
      SSH_AUTH_SOCK: "/private/tmp/agent",
      TMPDIR: "/var/folders/x/T/",
      USER: "kai",
    });
  });

  it("names no temp folder or save macOS and the arguments did not", () => {
    const env = mainEnv(each(LAUNCHD_SET), kai(null, null));

    assert.deepEqual(env, {
      HOME: "/Users/kai",
      LOGNAME: "kai",
      PATH: SYSTEM_PATH,
      SHELL: "/bin/zsh",
      USER: "kai",
    });
  });
});

describe("the account", () => {
  it("is the user database's", () => {
    assert.deepEqual(
      accountOf({ homedir: "/Users/kai", shell: "/bin/zsh", username: "kai" }, "/var/T/"),
      { home: "/Users/kai", name: "kai", shell: "/bin/zsh", temp: "/var/T/" },
    );
    assert.equal(
      accountOf({ homedir: "/Users/kai", shell: "/bin/zsh", username: "kai" }, "T").temp,
      null,
    );
  });

  it("refuses a home that is no folder and an account with no shell", () => {
    assert.throws(
      () => accountOf({ homedir: "kai", shell: "/bin/zsh", username: "kai" }, null),
      /no home folder/u,
    );
    assert.throws(
      () => accountOf({ homedir: "/Users/kai", shell: null, username: "kai" }, null),
      /no login shell/u,
    );
  });
});

describe("the save", () => {
  it("is the one --root= names, a whole token", () => {
    assert.equal(rootArg(["-psn_0_1", "--root=/scratch/save"]), "/scratch/save");
    assert.equal(rootArg(["--root="]), null);
    assert.equal(rootArg(["--root", "/scratch/save"]), null);
    assert.equal(rootArg([]), null);
  });

  it("is ~/.idlebiz, or the override read against the working directory", () => {
    assert.equal(rootDir("/Users/kai", null, "/w"), "/Users/kai/.idlebiz");
    assert.equal(rootDir("/Users/kai", "saves/../a/./b", "/w"), "/w/a/b");
    assert.equal(rootDir("/Users/kai", "/abs", "/w"), "/abs");
  });
});

describe("main's log", () => {
  const appData = "/Users/kai/Library/Application Support";

  it("goes where Console lists a Mac app's logs when packaged", () => {
    assert.equal(
      logsDir(true, "/Users/kai", appData, "/elsewhere"),
      "/Users/kai/Library/Logs/IdleBiz",
    );
  });

  it("keeps a development shell's apart, one folder a save", () => {
    assert.equal(
      logsDir(false, "/Users/kai", appData, "/Users/kai/.idlebiz"),
      `${appData}/IdleBiz (dev)/logs`,
    );

    const one = logsDir(false, "/Users/kai", appData, "/tmp/a");
    const other = logsDir(false, "/Users/kai", appData, "/tmp/b");

    assert.match(one, /\/IdleBiz \(dev\)\/roots\/[0-9a-f]{16}\/logs$/u);
    assert.notEqual(one, other);
  });
});

describe("the runtime", () => {
  it("is the checkout's server on the terminal's node in development", () => {
    assert.deepEqual(
      resolveRuntime({
        appPath: "/repo/apps/desktop",
        execPath: "/repo/node_modules/electron/Electron",
        packaged: false,
        resourcesPath: "/nowhere",
      }),
      { cliDir: "/repo/apps/cli", node: "node" },
    );
  });

  it("is the app's own node and server, and refuses an incomplete install", () => {
    const app = mkdtempSync(path.join(tmpdir(), "idlebiz-runtime-"));
    const macos = path.join(app, "MacOS");
    const server = path.join(app, "Resources", "server");

    const where = {
      appPath: path.join(app, "Resources", "app.asar"),
      execPath: path.join(macos, "IdleBiz"),
      packaged: true,
      resourcesPath: path.join(app, "Resources"),
    };

    assert.throws(() => resolveRuntime(where), /MacOS\/node is missing/u);

    mkdirSync(macos, { recursive: true });
    writeFileSync(path.join(macos, "node"), "");
    mkdirSync(path.join(server, "dist", "page"), { recursive: true });
    mkdirSync(path.join(server, "resources", "skills"), { recursive: true });
    writeFileSync(path.join(server, "dist", "index.js"), "");

    assert.throws(() => resolveRuntime(where), /page\/index.html is missing/u);

    writeFileSync(path.join(server, "dist", "page", "index.html"), "");

    assert.deepEqual(resolveRuntime(where), { cliDir: server, node: path.join(macos, "node") });
  });
});
