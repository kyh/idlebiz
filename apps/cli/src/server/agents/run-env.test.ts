import { RUNNERS } from "@repo/agent-driver/registry";
import { RUNNER_IDS } from "@repo/domain/runners";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runEnv } from "./run-env.ts";

const PROVIDERS = ["ANTHROPIC_", "OPENAI_"];

describe("runEnv", () => {
  it("drops every variable named like a credential", () => {
    const dropped = [
      "GH_TOKEN",
      "NPM_TOKEN",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_ACCESS_KEY_ID",
      "VERCEL_TOKEN",
      "STRIPE_SECRET_KEY",
      "HOMEBREW_GITHUB_API_TOKEN",
      "X_AUTH",
      "db_password",
      "MAILGUN_APIKEY",
      "DEPLOY_PRIVATE_KEY",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "STRIPE_KEY",
      "STRIPE_LIVE_KEY",
      "RESEND_KEY",
      "DEPLOY_KEY",
      "SUPABASE_SERVICE_ROLE_KEY",
      "GITHUB_PAT",
      "SENTRY_DSN",
      "SLACK_WEBHOOK_URL",
      "SSH_AUTH_SOCK",
      "PGPASSWORD",
      "MYSQL_PWD",
      "SMTP_PASS",
      "GPG_PASSPHRASE",
      "BW_SESSION",
      "BW_CLIENTSECRET",
      "OP_SESSION_my",
    ];

    const env = runEnv(Object.fromEntries(dropped.map((name) => [name, "secret"])), PROVIDERS);
    assert.deepEqual(env, {});
  });

  it("keeps the rest and the runner's own login", () => {
    const base = {
      ANTHROPIC_API_KEY: "sk-ant",
      API_URL: "https://api.example.com/v1",
      GIT_AUTHOR_NAME: "Kai",
      HOME: "/Users/kai",
      KEYCHAIN: "login",
      LANG: "en_US.UTF-8",
      OLDPWD: "/Users/kai",
      OPENAI_API_KEY: "sk-openai",
      PATH: "/usr/bin",
      PGPASSFILE: "/Users/kai/work/.pgpass",
      PWD: "/Users/kai/work",
      SSH_ASKPASS: "/usr/local/bin/askpass",
      TERM_SESSION_ID: "w0t0p0:1",
      TOKENIZERS_PARALLELISM: "false",
      XDG_SESSION_TYPE: "tty",
    };

    assert.deepEqual(runEnv(base, PROVIDERS), base);
  });

  it("drops a URL with a login in it, whatever its name, but not the proxy runs reach out through", () => {
    const base = {
      DATABASE_URL: "postgres://app:hunter2@db.internal:5432/prod",
      HTTPS_PROXY: "http://kai:pw@proxy.corp:8080",
      REDIS_URL: "redis://:hunter2@cache:6379",
      SITE_URL: "https://acme.vercel.app",
      https_proxy: "http://kai:pw@proxy.corp:8080",
    };

    assert.deepEqual(runEnv(base, PROVIDERS), {
      HTTPS_PROXY: "http://kai:pw@proxy.corp:8080",
      SITE_URL: "https://acme.vercel.app",
      https_proxy: "http://kai:pw@proxy.corp:8080",
    });
  });

  it("keeps a provider's key only for the runner that names it", () => {
    const base = { ANTHROPIC_API_KEY: "sk-ant", OPENAI_API_KEY: "sk-openai" };
    assert.deepEqual(runEnv(base, ["OPENAI_"]), { OPENAI_API_KEY: "sk-openai" });
  });

  for (const runner of RUNNER_IDS) {
    it(`gives ${runner} no AWS key but Bedrock's own`, () => {
      const base = {
        AWS_ACCESS_KEY_ID: "AKIA",
        AWS_BEARER_TOKEN_BEDROCK: "bedrock",
        AWS_PROFILE: "founder",
        AWS_REGION: "us-east-1",
        AWS_SECRET_ACCESS_KEY: "secret",
        AWS_SESSION_TOKEN: "session",
      };

      assert.deepEqual(runEnv(base, RUNNERS[runner].providerEnv), {
        AWS_BEARER_TOKEN_BEDROCK: "bedrock",
        AWS_PROFILE: "founder",
        AWS_REGION: "us-east-1",
      });
    });
  }

  it("leaves out variables that are unset", () => {
    assert.deepEqual(runEnv({ PATH: "/usr/bin", UNSET: undefined }, []), { PATH: "/usr/bin" });
  });
});
