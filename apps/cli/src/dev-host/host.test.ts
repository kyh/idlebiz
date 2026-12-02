import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mainEnv } from "./host.ts";
import { restoreEnv, stubEnv } from "@repo/test-support/env";

afterEach(restoreEnv);

const quiet = () => {};

describe("main's env under the dev host", () => {
  it("drops the terminal's variables node loads code by as it starts", () => {
    stubEnv("NODE_OPTIONS", "--require /tmp/x.js");
    stubEnv("OPENSSL_CONF", "/tmp/openssl.cnf");
    stubEnv("IDLEBIZ_DEV_HOST_KEPT", "kept");
    const env = mainEnv({ env: { NODE_ENV: "development" }, log: quiet });
    assert.equal(env.NODE_OPTIONS, undefined);
    assert.equal(env.OPENSSL_CONF, undefined);
    assert.equal(env.IDLEBIZ_DEV_HOST_KEPT, "kept");
    assert.equal(env.NODE_ENV, "development");
  });

  it("drops each of the terminal's names `inherit` refuses, and nothing it hands main itself", () => {
    stubEnv("ANTHROPIC_AUTH_TOKEN", "a real login");
    stubEnv("CLAUDE_CODE_USE_BEDROCK", "1");
    stubEnv("OPENAI_API_KEY", "another");
    stubEnv("PATH", "/usr/bin:/bin");

    const env = mainEnv({
      env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:1" },
      inherit: (name) => !/^(?:ANTHROPIC_|CLAUDE_|OPENAI_)/u.test(name),
      log: quiet,
    });

    assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(env.CLAUDE_CODE_USE_BEDROCK, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.PATH, "/usr/bin:/bin");
    assert.equal(env.ANTHROPIC_BASE_URL, "http://127.0.0.1:1");
  });

  it("hands main its save, and what the host hands over the terminal's", () => {
    stubEnv("IDLEBIZ_ROOT_DIR", "/the/terminal's");
    stubEnv("CLAUDE_BIN", "/the/terminal's/claude");
    const env = mainEnv({ env: { CLAUDE_BIN: "/stand-in/claude" }, log: quiet, root: "/a/save" });
    assert.equal(env.IDLEBIZ_ROOT_DIR, "/a/save");
    assert.equal(env.CLAUDE_BIN, "/stand-in/claude");
  });
});
