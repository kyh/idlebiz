import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { TestContext } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { freshModules } from "@repo/test-support/fresh-modules";
import { waitFor } from "@repo/test-support/wait-for";
import type { Host, Launch } from "./host.ts";

const SIX_HOURS = 6 * 60 * 60_000;

const launchOf = (packaged: boolean) =>
  ({
    openedAtLogin: false,
    packaged,
    pageDevUrl: null,
    vault: null,
  }) satisfies Launch;

const unasked = (): never => {
  throw new Error("main asks the shell no such thing here");
};

type Feed = () => Promise<{ version: string } | null>;

const shellOf = (feed: Feed) => {
  const told: string[] = [];
  const installed: string[] = [];
  const boxes: (string | null)[] = [];

  const host: Host = {
    checkUpdate: async () => await feed(),
    copyText: unasked,
    installUpdate: async (version) => {
      const newest = await feed();

      if (newest?.version !== version) {
        throw new Error(`the feed offers ${newest?.version ?? "nothing"} now`);
      }

      installed.push(version);
    },
    keepAwake: unasked,
    loginItem: unasked,
    messageBox: ({ detail }) => {
      boxes.push(detail);

      return Promise.resolve();
    },
    notify: ({ title }) => {
      told.push(title);
    },
    open: unasked,
    relaunch: unasked,
    tray: unasked,
    vaultDelete: unasked,
    vaultSet: unasked,
  };

  return { boxes, host, installed, told };
};

const load = async (packaged: boolean, host: Host) => {
  freshModules();
  const hostModule = await import("./host.ts");
  hostModule.setHost(host, launchOf(packaged));

  return await import("./updates.ts");
};

const sixHoursOn = async (t: TestContext) => {
  t.mock.timers.tick(SIX_HOURS);
  await settle();
};

describe("IdleBiz's own updates", () => {
  it("are off in a dev build, which asks the shell nothing", async () => {
    let asked = 0;

    const newest = () => {
      asked += 1;

      return Promise.resolve({ version: "0.4.0" });
    };

    const updates = await load(false, shellOf(newest).host);
    updates.startUpdateChecks(() => {});
    assert.deepEqual(updates.updateStatus(), {
      kind: "off",
      why: "Only the installed app updates itself.",
    });
    assert.equal(asked, 0);
  });

  it("offer a newer release as soon as one is found, and tell the founder once a version", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    let newest: { version: string } | null = null;
    const shell = shellOf(() => Promise.resolve(newest));
    const updates = await load(true, shell.host);
    const changed = t.mock.fn();
    updates.startUpdateChecks(changed);
    assert.deepEqual(updates.updateStatus(), { kind: "checking" });
    await waitFor(() => {
      assert.deepEqual(updates.updateStatus(), { kind: "current" });
    });

    newest = { version: "0.4.0" };
    await sixHoursOn(t);
    assert.deepEqual(updates.updateStatus(), { kind: "available", version: "0.4.0" });
    await sixHoursOn(t);
    newest = { version: "0.5.0" };
    await sixHoursOn(t);

    assert.deepEqual(updates.updateStatus(), { kind: "available", version: "0.5.0" });
    assert.deepEqual(shell.told, ["IdleBiz 0.4.0 is ready", "IdleBiz 0.5.0 is ready"]);
    assert.equal(changed.mock.callCount(), 4);
  });

  it("show a check that fails as its reason, until the next one", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    let answers = false;

    const shell = shellOf(() =>
      answers
        ? Promise.resolve(null)
        : Promise.reject(new Error("the release feed did not answer")),
    );

    const updates = await load(true, shell.host);
    updates.startUpdateChecks(() => {});
    await waitFor(() => {
      assert.deepEqual(updates.updateStatus(), {
        kind: "failed",
        reason: "the release feed did not answer",
      });
    });

    answers = true;
    await sixHoursOn(t);
    assert.deepEqual(updates.updateStatus(), { kind: "current" });
  });

  it("keep a release on offer through a check that fails, since the founder was told of it", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    let answers = true;

    const shell = shellOf(() =>
      answers
        ? Promise.resolve({ version: "0.4.0" })
        : Promise.reject(new Error("the release feed did not answer")),
    );

    const updates = await load(true, shell.host);
    updates.startUpdateChecks(() => {});
    await waitFor(() => {
      assert.deepEqual(updates.updateStatus(), { kind: "available", version: "0.4.0" });
    });

    answers = false;
    await sixHoursOn(t);
    assert.deepEqual(updates.updateStatus(), { kind: "available", version: "0.4.0" });
  });

  it("install only a release on offer, and offer it again when its download fails", async () => {
    const shell = shellOf(() => Promise.resolve(null));
    const updates = await load(true, shell.host);
    updates.startUpdateChecks(() => {});
    await waitFor(() => {
      assert.deepEqual(updates.updateStatus(), { kind: "current" });
    });
    await assert.rejects(updates.installUpdate(), /No update is waiting to install\./u);

    const offered = shellOf(() => Promise.resolve({ version: "0.4.0" }));

    const offering = await load(true, {
      ...offered.host,
      installUpdate: () => Promise.reject(new Error("the download was cut off")),
    });

    offering.startUpdateChecks(() => {});
    await waitFor(() => {
      assert.deepEqual(offering.updateStatus(), { kind: "available", version: "0.4.0" });
    });
    await assert.rejects(
      offering.installUpdate(),
      /IdleBiz 0\.4\.0 could not be downloaded: the download was cut off/u,
    );
    assert.deepEqual(offering.updateStatus(), { kind: "available", version: "0.4.0" });
  });

  it("offer what the feed offers once a download finds it has moved on", async () => {
    let newest: { version: string } | null = { version: "0.4.0" };
    const shell = shellOf(() => Promise.resolve(newest));
    const updates = await load(true, shell.host);
    updates.startUpdateChecks(() => {});
    await waitFor(() => {
      assert.deepEqual(updates.updateStatus(), { kind: "available", version: "0.4.0" });
    });

    newest = { version: "0.5.0" };
    await assert.rejects(
      updates.installUpdate(),
      /IdleBiz 0\.4\.0 could not be downloaded: the feed offers 0\.5\.0 now/u,
    );
    assert.deepEqual(updates.updateStatus(), { kind: "available", version: "0.5.0" });
    assert.deepEqual(shell.told, ["IdleBiz 0.4.0 is ready", "IdleBiz 0.5.0 is ready"]);

    newest = null;
    await assert.rejects(updates.installUpdate(), /the feed offers nothing now/u);
    assert.deepEqual(updates.updateStatus(), { kind: "current" });
    assert.deepEqual(shell.installed, []);
  });

  it("keep an install under way, and refuse a second, since the app starts again on it", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    let newest: { version: string } | null = { version: "0.4.0" };
    const shell = shellOf(() => Promise.resolve(newest));
    const updates = await load(true, shell.host);
    const changed = t.mock.fn();
    updates.startUpdateChecks(changed);
    await waitFor(() => {
      assert.deepEqual(updates.updateStatus(), { kind: "available", version: "0.4.0" });
    });

    await updates.installUpdate();
    assert.equal(changed.mock.callCount(), 2);
    newest = null;
    await sixHoursOn(t);

    assert.deepEqual(shell.installed, ["0.4.0"]);
    assert.deepEqual(updates.updateStatus(), { kind: "installing", version: "0.4.0" });
    await assert.rejects(updates.installUpdate(), /IdleBiz 0\.4\.0 is already downloading\./u);
  });

  it("from the menu bar, install as Settings does, and say in a box what stops it", async () => {
    const shell = shellOf(() => Promise.resolve({ version: "0.4.0" }));
    const updates = await load(true, shell.host);
    updates.startUpdateChecks(() => {});
    await waitFor(() => {
      assert.deepEqual(updates.updateStatus(), { kind: "available", version: "0.4.0" });
    });

    await updates.installFromMenu();
    await updates.installFromMenu();

    assert.deepEqual(shell.installed, ["0.4.0"]);
    assert.deepEqual(shell.boxes, ["IdleBiz 0.4.0 is already downloading."]);
  });

  it("from the menu bar, never reject, even when no box can be shown", async (t) => {
    const updates = await load(true, {
      ...shellOf(() => Promise.resolve(null)).host,
      messageBox: () => Promise.reject(new Error("the shell is gone")),
    });

    const logged = t.mock.method(console, "error");

    try {
      assert.equal(await updates.installFromMenu(), undefined);
      assert.ok(
        logged.mock.calls.some(
          ({ arguments: [label, detail] }) =>
            label === "[update from the menu]" &&
            isDeepStrictEqual(detail, new Error("the shell is gone")),
        ),
      );
    } finally {
      logged.mock.restore();
    }
  });
});
