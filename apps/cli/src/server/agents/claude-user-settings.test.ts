import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { claudeUserSettings } from "./claude-user-settings.ts";

describe("claudeUserSettings", () => {
  let configDir = "";

  beforeEach(() => {
    configDir = mkdtempSync(path.join(tmpdir(), "idlebiz-claude-user-settings-"));
  });

  afterEach(() => {
    rmSync(configDir, { force: true, recursive: true });
  });

  const settle = (json: string) => {
    writeFileSync(path.join(configDir, "settings.json"), json);
  };

  it("carries a sign-in kept in the founder's settings, as their shell's would reach a run", async () => {
    const settings = {
      apiKeyHelper: "~/bin/anthropic-key",
      awsAuthRefresh: "aws sso login",
      env: {
        ANTHROPIC_VERTEX_PROJECT_ID: "acme",
        AWS_BEARER_TOKEN_BEDROCK: "bedrock-token",
        AWS_REGION: "us-east-1",
        CLAUDE_CODE_USE_BEDROCK: "1",
        GH_TOKEN: "founder-gh",
        HTTPS_PROXY: "http://proxy.corp:8080",
        MAX_THINKING_TOKENS: 1024,
      },
      hooks: { Stop: [] },
      permissions: { allow: ["Bash"] },
    };

    settle(JSON.stringify(settings));
    assert.deepEqual(await claudeUserSettings(configDir), {
      env: {
        ANTHROPIC_VERTEX_PROJECT_ID: "acme",
        AWS_BEARER_TOKEN_BEDROCK: "bedrock-token",
        AWS_REGION: "us-east-1",
        CLAUDE_CODE_USE_BEDROCK: "1",
        HTTPS_PROXY: "http://proxy.corp:8080",
        MAX_THINKING_TOKENS: "1024",
      },
      settings: { apiKeyHelper: "~/bin/anthropic-key", awsAuthRefresh: "aws sso login" },
    });
  });

  it("carries the model and effort the founder picked, so a run is billed for what they chose", async () => {
    const choice = {
      alwaysThinkingEnabled: false,
      effortLevel: "high",
      model: "haiku",
      modelOverrides: { "claude-opus-5-5": "arn:aws:bedrock:us-east-1:1:inference-profile/opus" },
      modelSettings: { "claude-opus-5": { effortLevel: "xhigh" } },
    };

    settle(JSON.stringify({ ...choice, availableModels: ["haiku"], theme: "dark" }));
    assert.deepEqual(await claudeUserSettings(configDir), { env: {}, settings: choice });
  });

  it("leaves out a model choice claude could not read, and still signs in", async () => {
    settle(JSON.stringify({ apiKeyHelper: "~/bin/key", effortLevel: 3, model: ["haiku"] }));
    assert.deepEqual(await claudeUserSettings(configDir), {
      env: {},
      settings: { apiKeyHelper: "~/bin/key", effortLevel: undefined, model: undefined },
    });
  });

  it("carries nothing from settings that are missing or that claude could not read either", async () => {
    const none = { env: {}, settings: {} };
    assert.deepEqual(await claudeUserSettings(configDir), none);
    settle("{ not json");
    assert.deepEqual(await claudeUserSettings(configDir), none);
    settle(JSON.stringify({ apiKeyHelper: 7, env: "CLAUDE_CODE_USE_BEDROCK=1" }));
    assert.deepEqual(await claudeUserSettings(configDir), none);
  });
});
