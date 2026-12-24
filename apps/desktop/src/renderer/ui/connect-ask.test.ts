import assert from "node:assert/strict";
import { it } from "node:test";
import type { StripeKeyStatus } from "@repo/domain/integrations";
import { connectAskCopy } from "./connect-ask.ts";

const testKey: StripeKeyStatus = { last4: "4242", livemode: false, state: "set" };

it("says a connection resumes the task", () => {
  const resumes = "Their task resumes automatically once connected.";

  assert.deepEqual(connectAskCopy("vercel", testKey), { button: "Connect Vercel", resumes });
  assert.deepEqual(connectAskCopy("stripe", { state: "unset" }), {
    button: "Connect Stripe",
    resumes,
  });
});

it("asks for the live account while the key held is a test one, refused or not", () => {
  for (const state of ["set", "refused"] as const) {
    assert.match(connectAskCopy("stripe", { ...testKey, state }).resumes, /in test mode/u);
  }
});

it("sends the founder to Stripe over a live key that falls short", () => {
  const { button, resumes } = connectAskCopy("stripe", { ...testKey, livemode: true });

  assert.equal(button, "Connect Stripe again");
  assert.match(resumes, /in your Stripe Dashboard, under API keys/u);
});
