import { existsSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkSandbox } from "./check.ts";
import { SANDBOX } from "./sandbox.fixture.ts";
import { readBack } from "./read-back.ts";

describe("checkSandbox", () => {
  it("runs each runner's runtime under the profile against canaries where no rule lets it write, never the real keys", async () => {
    const seen: { argv: readonly string[]; env: Record<string, string> }[] = [];

    const check = await checkSandbox(SANDBOX, (argv, env) => {
      seen.push({ argv, env });

      return Promise.resolve(0);
    });

    assert.deepEqual(check, { kind: "holds" });
    assert.equal(seen.length, 2);

    for (const { argv, env } of seen) {
      const { allowed, denied, runs } = readBack(argv);
      const [canary = "", written = ""] = runs.slice(-2);
      assert.notEqual(canary, "/Users/me/.idlebiz/vault.json");
      assert.ok(denied("file-read* file-write*").includes(canary));
      assert.ok(denied("file-read* file-write*").includes("/Users/me/.idlebiz/vault.json"));
      assert.equal(path.dirname(written), path.dirname(canary));
      assert.ok(!allowed("file-write*").includes("/private/tmp"));
      assert.equal(runs[0], process.execPath);
      assert.deepEqual(env, {});
      assert.equal(existsSync(canary), false);
    }
  });

  for (const [code, check] of [
    [null, { kind: "unavailable" }],
    [3, { kind: "read-unreadable" }],
    [5, { kind: "wrote-outside" }],
    [71, { code: 71, kind: "failed" }],
  ] as const) {
    it(`finds the sandbox broken when a probe ends ${String(code)}`, async () => {
      assert.deepEqual(
        await checkSandbox(SANDBOX, (argv) =>
          Promise.resolve(argv.some((word) => word.endsWith("written-by-codex")) ? code : 0),
        ),
        check,
      );
    });
  }
});
