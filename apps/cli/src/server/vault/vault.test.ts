import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { inheritedEnv } from "../../env.ts";
import { RefusalError } from "../refusal.ts";
import { tempSave } from "../test-support/save.ts";
import { fileVault, keychainVault } from "../test-support/vault.ts";
import {
  clearVault,
  deleteSecret,
  getSecret,
  hasSecret,
  heldKeyIn,
  secretsUnder,
  setSecret,
  vaultFile,
} from "./vault.ts";
import { restoreEnv, stubEnv } from "@repo/test-support/env";

afterEach(restoreEnv);

tempSave();

beforeEach(() => {
  rmSync(vaultFile(), { force: true });
  fileVault();
});

afterEach(() => {
  restoreEnv();
});

describe("a development launch's vault.json", () => {
  it("is seeded at boot when missing, readable by the founder alone, saying the keys stay with IdleBiz", () => {
    assert.ok(readFileSync(vaultFile(), "utf-8").includes("never given to your employees"));
    assert.equal(statSync(vaultFile()).mode.toString(8).slice(-3), "600");
  });

  it("keeps the other keys and the notes when one is set or deleted", async () => {
    writeFileSync(vaultFile(), '{"STRIPE_SECRET_KEY":"1","_readme":"mine"}');

    await setSecret("VERCEL_TOKEN", "2");
    assert.equal(getSecret("STRIPE_SECRET_KEY"), "1");
    assert.equal(getSecret("VERCEL_TOKEN"), "2");

    await deleteSecret("VERCEL_TOKEN");
    assert.equal(getSecret("STRIPE_SECRET_KEY"), "1");
    assert.equal(getSecret("VERCEL_TOKEN"), null);
    assert.ok(readFileSync(vaultFile(), "utf-8").includes('"_readme": "mine"'));
  });

  it("uses a key pasted into it at once", () => {
    writeFileSync(vaultFile(), '{"VERCEL_TOKEN":"pasted"}');
    assert.equal(getSecret("VERCEL_TOKEN"), "pasted");
  });

  it("forgets a key set blank", async () => {
    await setSecret("VERCEL_TOKEN", "2");
    await setSecret("VERCEL_TOKEN", "");
    assert.equal(getSecret("VERCEL_TOKEN"), null);
    assert.equal(hasSecret("VERCEL_TOKEN"), false);
  });

  it("reads only a name IdleBiz holds or set_env kept", () => {
    writeFileSync(vaultFile(), '{"VERCEL_TOKEN":"1","ENV/acme/site/DATABASE_URL":"postgres://x"}');
    // @ts-expect-error -- a misspelt name reads as no key, so it must not compile
    assert.equal(getSecret("VERCEL_TOKN"), null);
    assert.deepEqual(secretsUnder("ENV/acme/"), new Map([["site/DATABASE_URL", "postgres://x"]]));
  });

  it("keeps every key out of this process's env, and so every run's", async () => {
    stubEnv("PRINTFUL_TOKEN", "from the shell");
    const before = inheritedEnv().VERCEL_TOKEN;

    await setSecret("VERCEL_TOKEN", "saved");
    await deleteSecret("PRINTFUL_TOKEN");

    assert.equal(inheritedEnv().VERCEL_TOKEN, before);
    assert.equal(inheritedEnv().PRINTFUL_TOKEN, "from the shell");
  });

  describe("broken by hand", () => {
    const broken = '{"STRIPE_SECRET_KEY":"1",}';

    beforeEach(() => {
      writeFileSync(vaultFile(), broken);
    });

    it("is reported at boot and left as the founder wrote it", () => {
      assert.equal(fileVault()?.where, vaultFile());
      assert.equal(getSecret("STRIPE_SECRET_KEY"), null);
      assert.equal(readFileSync(vaultFile(), "utf-8"), broken);
    });

    it("refuses a change over it, as a sentence", async () => {
      await assert.rejects(setSecret("VERCEL_TOKEN", "2"), RefusalError);
      await assert.rejects(deleteSecret("STRIPE_SECRET_KEY"), /it will not be overwritten/u);
      assert.equal(readFileSync(vaultFile(), "utf-8"), broken);
    });
  });
});

describe("a packaged launch's Keychain", () => {
  it("reads the keys the shell read at hello, and none of a dev file", () => {
    writeFileSync(vaultFile(), '{"VERCEL_TOKEN":"from the file"}');
    keychainVault({ keys: { STRIPE_SECRET_KEY: "sk_live_founder1234" } });

    assert.equal(getSecret("STRIPE_SECRET_KEY"), "sk_live_founder1234");
    assert.equal(getSecret("VERCEL_TOKEN"), null);
  });

  it("asks the shell to keep each change, and holds it once kept", async () => {
    const { calls } = keychainVault({ keys: { VERCEL_TOKEN: "old_token_0000" } });

    await setSecret("STRIPE_SECRET_KEY", "sk_live_founder1234");
    await setSecret("VERCEL_TOKEN", "");

    assert.deepEqual(calls, [
      ["STRIPE_SECRET_KEY", "sk_live_founder1234"],
      ["VERCEL_TOKEN", null],
    ]);
    assert.equal(getSecret("STRIPE_SECRET_KEY"), "sk_live_founder1234");
    assert.equal(getSecret("VERCEL_TOKEN"), null);
    assert.equal(existsSync(vaultFile()), true);
    assert.ok(!readFileSync(vaultFile(), "utf-8").includes("sk_live_founder1234"));
  });

  it("keeps what it held when the Keychain refuses a change, saying why", async () => {
    keychainVault({
      keys: { VERCEL_TOKEN: "old_token_0000" },
      refusing: "User interaction is not allowed.",
    });

    const setting = setSecret("VERCEL_TOKEN", "new_token_0000");

    await assert.rejects(setting, RefusalError);
    await assert.rejects(
      setting,
      /IdleBiz could not keep VERCEL_TOKEN: User interaction is not allowed\./u,
    );
    assert.equal(getSecret("VERCEL_TOKEN"), "old_token_0000");
  });

  it("names a key it would not give, which still counts as held until replaced", async () => {
    const { problem } = keychainVault({ refused: ["STRIPE_SECRET_KEY", "SOMETHING_ELSE"] });

    assert.equal(
      problem?.cause.message,
      "The Keychain would not give IdleBiz STRIPE_SECRET_KEY. Enter each again in the app.",
    );
    assert.equal(getSecret("STRIPE_SECRET_KEY"), null);
    assert.equal(hasSecret("STRIPE_SECRET_KEY"), true);

    await setSecret("STRIPE_SECRET_KEY", "sk_live_again5678");
    assert.equal(getSecret("STRIPE_SECRET_KEY"), "sk_live_again5678");
  });

  it("says so when the Keychain would not list its keys at all", () => {
    assert.ok(
      keychainVault({ listed: false }).problem?.cause.message.includes(
        "The Keychain would not list IdleBiz's keys",
      ),
    );
    assert.equal(getSecret("STRIPE_SECRET_KEY"), null);
  });

  it("forgets every key on a reset, a refused one too", async () => {
    const { calls } = keychainVault({
      keys: { "ENV/acme/site/DATABASE_URL": "postgres://x", VERCEL_TOKEN: "old_token_0000" },
      refused: ["STRIPE_SECRET_KEY"],
    });

    await clearVault();

    assert.deepEqual(calls.map(([name]) => name).toSorted(), [
      "ENV/acme/site/DATABASE_URL",
      "STRIPE_SECRET_KEY",
      "VERCEL_TOKEN",
    ]);
    assert.equal(hasSecret("STRIPE_SECRET_KEY"), false);
    assert.equal(heldKeyIn("old_token_0000"), null);
  });
});
