import { implement } from "@orpc/server";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { contract } from "@repo/contract/contract";
import type { AuthFlowEvent } from "@repo/domain/domain";
import { setHost } from "../server/host.ts";
import type { Host } from "../server/host.ts";
import { broadcast } from "../server/lib/broadcast.ts";
import { founderActions } from "../server/page/founder-actions.ts";
import { createPageRouter } from "../server/page/router.ts";
import { servePage } from "../server/test-support/page.ts";
import { freshSave } from "../server/test-support/save.ts";
import { unheardConnections } from "../server/test-support/stripe-cli.ts";
import { printable } from "./founder-io.ts";
import { founderShell } from "./test-support/founder-shell.ts";

const root = freshSave();
const os = implement(contract);

const router = createPageRouter({
  connections: unheardConnections(),
  founder: founderActions({
    announce: (task) => task,
    enqueue: () => null,
    file: () => {
      throw new Error("these tests file nothing");
    },
  }),
  resetGame: () => Promise.resolve(),
});

const setup: AuthFlowEvent[] = [];

servePage(root, {
  ...router,
  agents: {
    ...router.agents,
    startLogin: os.agents.startLogin.handler(() => {
      for (const event of setup) {
        broadcast("auth", event);
      }

      return { started: true };
    }),
  },
});

afterEach(() => {
  setup.length = 0;
});

const unasked = (): never => {
  throw new Error("main asks the shell no such thing here");
};

let opensAtLogin = false;

const mac: Host = {
  checkUpdate: unasked,
  copyText: unasked,
  installUpdate: unasked,
  keepAwake: unasked,
  loginItem: (on) => {
    opensAtLogin = on ?? opensAtLogin;

    return Promise.resolve(opensAtLogin ? "on" : "off");
  },
  messageBox: unasked,
  notify: unasked,
  open: unasked,
  relaunch: unasked,
  tray: unasked,
  vaultDelete: unasked,
  vaultSet: unasked,
};

describe("the founder's commands on the app", () => {
  it("follows a sign-in to its end, saying the page to open", async () => {
    setup.push(
      { message: "Found Claude Code", type: "progress" },
      { type: "url", url: "https://claude.ai/login" },
      { type: "done" },
    );
    const { lines, run } = founderShell(root);
    await run("login");
    assert.deepEqual(lines, [
      "Found Claude Code",
      "Sign in there, in your browser: https://claude.ai/login",
      "Signed in.",
    ]);
  });

  it("fails as a sign-in does", async () => {
    setup.push({ message: "the sign-in timed out", type: "error" });
    await assert.rejects(founderShell(root).run("login"), /the sign-in timed out/u);
  });

  it("gives up on what is under way, naming what can be", async () => {
    const { lines, run } = founderShell(root);
    await run("cancel", "connect");
    assert.deepEqual(lines, ["Cancelled the connect."]);
    await assert.rejects(run("cancel", "deploy"), /none of login, connect/u);
  });

  it("opens at login once told to, as macOS answers", async () => {
    setHost(mac, { openedAtLogin: false, packaged: true, pageDevUrl: null, vault: null });
    const { lines, run } = founderShell(root);
    await run("open-at-login", "on");
    await run("open-at-login");
    assert.equal(lines.length, 2);
    assert.ok(lines.every((line) => line.startsWith("IdleBiz starts in the menu bar")));
  });

  it("says why there is no update, and refuses to install none", async () => {
    const { lines, run } = founderShell(root);
    await run("update");
    assert.deepEqual(lines, ["Only the installed app updates itself."]);
    await assert.rejects(run("update", "--install"), /No update is waiting to install/u);
  });
});

it("prints no control character an employee wrote, but line breaks and tabs", () => {
  assert.equal(printable("a\u001B[2K\rb\n\tc\u0007"), "a[2Kb\n\tc");
});
