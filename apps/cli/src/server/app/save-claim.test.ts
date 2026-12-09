import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { SOCKET_PATH_MAX_BYTES, socketDirs } from "../control-plane.ts";
import { claimDir, claimSave } from "./save-claim.ts";

const ALREADY_OPEN = "IdleBiz is already open on this save";

const HOLDER = `require("node:net").createServer((c) => c.destroy()).listen(process.argv[1], () => process.stdout.write("held\\n"));`;

describe("the claim a main holds its save by", () => {
  let box = "";
  let root = "";
  let home = "";

  beforeEach(() => {
    box = mkdtempSync(path.join(process.platform === "darwin" ? "/tmp" : tmpdir(), "ib-claim-"));
    root = path.join(box, "save");
    home = path.join(box, "home");
  });

  afterEach(() => {
    rmSync(box, { force: true, recursive: true });
  });

  const crashedFile = () => {
    const dir = claimDir(root, home);
    mkdirSync(dir, { recursive: true });

    return path.join(dir, "0123456789abcdef.sock");
  };

  const claimTogether = async () =>
    await Promise.allSettled([1, 2, 3].map(async () => await claimSave(root, home)));

  it("refuses a second main on the same save, saying why, until the first lets it go", async () => {
    const first = await claimSave(root, home);
    await assert.rejects(claimSave(root, home), ALREADY_OPEN);
    first.release();
    assert.deepEqual(readdirSync(claimDir(root, home)), []);
    const next = await claimSave(root, home);
    next.release();
  });

  it("takes the save of a main that was killed, which holds nothing", async () => {
    const socket = crashedFile();

    const holder = spawn(process.execPath, ["-e", HOLDER, socket], {
      stdio: ["ignore", "pipe", "inherit"],
    });

    try {
      await once(holder.stdout, "data");
      await assert.rejects(claimSave(root, home), ALREADY_OPEN);
    } finally {
      holder.kill("SIGKILL");
      await once(holder, "exit");
    }

    assert.equal(existsSync(socket), true);
    const next = await claimSave(root, home);
    assert.equal(existsSync(socket), false);
    next.release();
  });

  it("clears a file in the claim's folder that is no socket", async () => {
    const file = crashedFile();
    writeFileSync(file, "");
    const next = await claimSave(root, home);
    assert.equal(existsSync(file), false);
    next.release();
  });

  it("keeps a main's claim from another that clears a crash's file after it claimed", async () => {
    const file = crashedFile();
    writeFileSync(file, "");
    const first = await claimSave(root, home);
    rmSync(file, { force: true });
    await assert.rejects(claimSave(root, home), ALREADY_OPEN);
    first.release();
  });

  it("lets one of several mains claiming at once hold the save, and never two", async () => {
    let holders = 0;

    for (let round = 0; round < 10; round += 1) {
      writeFileSync(crashedFile(), "");
      const claims = await claimTogether();
      const held = claims.filter((claim) => claim.status === "fulfilled");
      assert.ok(held.length <= 1);

      for (const claim of held) {
        claim.value.release();
        holders += 1;
      }
    }

    assert.ok(holders > 0);
  });

  it("claims a save whose path is too long for a socket beside the runs' folder in HOME", () => {
    const deep = path.join(box, "s".repeat(SOCKET_PATH_MAX_BYTES));
    assert.equal(claimDir(root, home), path.join(root, ".main"));
    assert.equal(claimDir(deep, home), `${socketDirs(deep, home).aside}.main`);
    assert.throws(
      () => claimDir(deep, path.join(box, "h".repeat(SOCKET_PATH_MAX_BYTES))),
      /could not claim its save/u,
    );
  });
});
