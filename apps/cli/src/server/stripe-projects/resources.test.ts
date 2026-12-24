import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freshSave } from "../test-support/save.ts";
import { fakeStripeCli } from "../test-support/stripe-cli.ts";
import { keyEnding, keysNamed, provision } from "./resources.ts";
import type { Provisioned } from "./resources.ts";

freshSave();

const cli = fakeStripeCli();

const keyOf = (made: Provisioned, suffix: string) => {
  assert.ok(made.kind === "made");

  return keyEnding(made.keys, suffix);
};

describe("provision", () => {
  it("adds the provider's free plan once it is asked for one, then hands over that resource's own keys", async () => {
    await provision("vercel/project", "site-side", { name: "side" });
    const made = await provision("vercel/project", "site-acme", { name: "acme" });

    assert.equal(keyOf(made, "_TOKEN"), "site-acme-token-0");
    assert.equal(keyOf(made, "_PROJECT_ID"), "prj_site-acme");
    assert.equal(cli.calls().filter((call) => call.startsWith("add vercel/hobby")).length, 1);
    assert.ok(!cli.calls().some((call) => call.includes("vercel/pro ")));
  });

  it("reads the keys of one made before, never making a second", async () => {
    await provision("neon/postgres", "db-acme");
    const again = await provision("neon/postgres", "db-acme");

    assert.equal(
      keyOf(again, "_CONNECTION_STRING"),
      "postgresql://owner:se'cret@ep-db-acme.eu.aws.neon.tech/neondb?sslmode=require",
    );
    assert.equal(cli.calls().filter((call) => call.startsWith("add neon/postgres")).length, 2);
  });

  it("tells a sign-in that ended apart from a call that failed", async () => {
    cli.refuse("status", { code: "PROJECTS_SESSION_UNUSABLE" });
    assert.deepEqual(await provision("neon/postgres", "db-acme"), { kind: "signed-out" });

    cli.refuse("add neon/postgres", { code: "PROVIDER_ERROR", message: "Neon is down" });
    assert.deepEqual(await provision("neon/postgres", "db-acme"), {
      kind: "failed",
      reason: "Neon is down",
    });
  });
});

describe("keysNamed", () => {
  it("has the provider replace the keys when asked for new ones", async () => {
    await provision("vercel/project", "site-acme", { name: "acme" });

    assert.equal(keyOf(await keysNamed("site-acme", false), "_TOKEN"), "site-acme-token-0");
    assert.equal(keyOf(await keysNamed("site-acme", true), "_TOKEN"), "site-acme-token-1");
  });

  it("fails on a resource nobody made", async () => {
    assert.partialDeepStrictEqual(await keysNamed("site-none", true), { kind: "failed" });
    assert.ok(!cli.calls().some((call) => call.startsWith("rotate")));
  });
});
