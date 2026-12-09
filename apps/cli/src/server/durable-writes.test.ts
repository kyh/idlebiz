import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import { atomicWrite } from "./lib/fs.ts";
import { savePrintfulToken } from "./printful/token.ts";
import { setSecret } from "./vault/vault.ts";
import * as store from "./store/store.ts";
import { foundAcme, freshSave } from "./test-support/save.ts";
import { answerFetch, interceptNetwork } from "./test-support/network.ts";

interceptNetwork();

const diskSteps: string[] = [];
const { fsyncSync, renameSync } = fs;

before(() => {
  mock.method(fs, "fsyncSync", (fd: number) => {
    diskSteps.push("flush");
    fsyncSync(fd);
  });
  mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    diskSteps.push(`name ${path.basename(String(to))}`);
    renameSync(from, to);
  });
  syncBuiltinESMExports();
});

after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
});

const disk = () => [...diskSteps];

const root = freshSave();

const flushedBefore = (name: string) => {
  const named = diskSteps.flatMap((step, at) => (step === `name ${name}` ? [at] : []));

  return named.length > 0 && named.every((at) => diskSteps[at - 1] === "flush");
};

beforeEach(() => {
  diskSteps.length = 0;
});

describe("atomicWrite", () => {
  it("flushes a durable file before it takes its name, and no other", () => {
    atomicWrite(path.join(root, "durable.json"), "{}", { durable: true });
    atomicWrite(path.join(root, "plain.json"), "{}");

    assert.deepEqual(disk(), ["flush", "name durable.json", "name plain.json"]);
  });
});

describe("what the founder would lose to an OS crash", () => {
  it("is flushed before it takes its name: founding's files, COMPANY.md, the sign-offs", () => {
    foundAcme();
    const steps = disk();
    const founded = steps.indexOf("name company");
    const staged = steps.slice(0, founded).filter((step) => step.startsWith("name "));

    assert.ok(staged.length > 1);
    assert.equal(
      staged.every((step) => flushedBefore(step.slice("name ".length))),
      true,
    );

    store.setAutopilot(false);
    store.grantApproval("task-1", "deploy");

    assert.equal(flushedBefore("COMPANY.md"), true);
    assert.equal(flushedBefore("approvals.json"), true);
  });

  it("is flushed before it takes its name: the keys, and the Printful store its token sells with", async () => {
    answerFetch((url: string) =>
      Promise.resolve(
        Response.json(
          url.endsWith("/v2/oauth-scopes")
            ? { data: [{ name: "View and manage orders", value: "orders" }] }
            : { data: [{ id: 42, name: "Acme Prints", type: "native" }] },
        ),
      ),
    );
    await setSecret("VERCEL_TOKEN", "vercel-token");
    await savePrintfulToken("pf_founder_token_0000000000abcd");

    assert.equal(flushedBefore("vault.json"), true);
    assert.equal(flushedBefore("printful-store.json"), true);
  });
});
