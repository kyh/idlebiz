import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPublicEnvName, publicValueRefusal } from "./env-name.ts";

const filler = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4";

describe("a public env name", () => {
  for (const [name, exposed] of [
    ["NEXT_PUBLIC_STRIPE_KEY", true],
    ["VITE_STRIPE_KEY", true],
    ["PUBLIC_STRIPE_KEY", true],
    ["EXPO_PUBLIC_STRIPE_KEY", true],
    ["STRIPE_PUBLISHABLE_KEY", false],
    ["MY_NEXT_PUBLIC_KEY", false],
  ] as const) {
    it(`reads ${name} as built into the page: ${String(exposed)}`, () => {
      assert.equal(isPublicEnvName(name), exposed);
    });
  }

  for (const [value, what] of [
    [`sk_live_${filler}`, "a Stripe secret or restricted key"],
    [`sk_org_live_${filler}`, "a Stripe secret or restricted key"],
    [`rk_live_${filler}`, "a Stripe secret or restricted key"],
    [`whsec_${filler}`, "a Stripe webhook signing secret"],
    ["-----BEGIN OPENSSH PRIVATE KEY-----\nb3Blbn", "a private key"],
    ["-----BEGIN RSA PRIVATE KEY-----", "a private key"],
    [`ghp_${filler}`, "a GitHub token"],
    [`gho_${filler}`, "a GitHub token"],
    [`github_pat_${filler}`, "a GitHub token"],
    [`sk-ant-api03-${filler}`, "an Anthropic API key"],
    [`sk-proj-${filler}`, "an OpenAI API key"],
    ["AKIAIOSFODNN7EXAMPLE", "an AWS access key"],
    ["ASIAIOSFODNN7EXAMPLE", "an AWS access key"],
    [`re_${filler}`, "a Resend API key"],
    ["xoxb-1234567890-abcdefghij", "a Slack token"],
  ] as const) {
    it(`refuses ${value} under a public name`, () => {
      const refused = publicValueRefusal("NEXT_PUBLIC_KEY", value);

      assert.ok(refused?.includes(`that value looks like ${what}`));
      assert.ok(refused?.includes("a NEXT_PUBLIC_ name is built into the page"));
      assert.ok(refused?.includes("server-only name"));
      assert.ok(!refused?.includes(value));
    });
  }

  for (const value of [
    `pk_live_${filler}`,
    `pk_test_${filler}`,
    "https://acme.dev",
    "G-ABC123XYZ9",
    `desk_${filler}`,
    `risk-${filler}`,
  ]) {
    it(`takes ${value}, which any visitor may read`, () => {
      assert.equal(publicValueRefusal("VITE_KEY", value), null);
    });
  }

  it("leaves a server-only name's value to the other checks", () => {
    assert.equal(publicValueRefusal("STRIPE_WEBHOOK_SECRET", `whsec_${filler}`), null);
  });
});
