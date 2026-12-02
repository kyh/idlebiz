import assert from "node:assert/strict";
import { it } from "node:test";
import type { StripeKeyStatus } from "@repo/domain/integrations";
import { connectAskCopy } from "./connect-ask.ts";

const noKey: StripeKeyStatus = { state: "unset" };
const testKey: StripeKeyStatus = { last4: "4242", livemode: false, state: "set" };
const liveKey: StripeKeyStatus = { last4: "4242", livemode: true, state: "set" };

it("says a connection resumes the task, and a Stripe ask once a key is saved", () => {
  assert.deepEqual(connectAskCopy("vercel", testKey), {
    button: "Connect Vercel",
    resumes: "Their task resumes automatically once connected.",
  });
  assert.deepEqual(connectAskCopy("stripe", noKey), {
    button: "Add Stripe key",
    resumes: "Their task resumes automatically once the key is saved.",
  });
  assert.deepEqual(connectAskCopy("stripe", liveKey), {
    button: "Replace Stripe key",
    resumes: "Their task resumes automatically once a key with what it needs is saved.",
  });
});

it("asks for a live key while the saved one is a test one, refused or not", () => {
  const copy = {
    button: "Replace Stripe key",
    resumes:
      "Stripe is in test mode, where no charge counts: their task resumes once a live key replaces the test one.",
  };

  assert.deepEqual(connectAskCopy("stripe", testKey), copy);
  assert.deepEqual(connectAskCopy("stripe", { ...testKey, state: "refused" }), copy);
});

it("says Stripe turned away a live key it refused", () => {
  assert.deepEqual(connectAskCopy("stripe", { ...liveKey, state: "refused" }), {
    button: "Replace Stripe key",
    resumes: "Stripe turned the saved key away: their task resumes once a key it takes is saved.",
  });
});
