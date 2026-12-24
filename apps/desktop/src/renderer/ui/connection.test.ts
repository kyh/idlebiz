import assert from "node:assert/strict";
import { it } from "node:test";
import type { Connections } from "@repo/domain/connections";
import { connectionView, waitingOnFounder } from "./connection.ts";

const APPROVING: Connections = {
  connected: ["vercel"],
  connecting: {
    at: "stripe",
    code: "calm-blue-sky",
    kind: "approval",
    service: "neon",
    url: "https://dashboard.stripe.com/x",
  },
};

it("sends the founder to whoever has to approve it, with the code that page shows", () => {
  assert.deepEqual(connectionView(APPROVING, "neon"), {
    doing: "Approve IdleBiz on the Stripe page in your browser.",
    kind: "going",
    page: { code: "calm-blue-sky", url: "https://dashboard.stripe.com/x" },
  });
  assert.equal(waitingOnFounder(APPROVING), "waiting for you to approve Stripe in your browser");
});

it("holds every other account while one is being connected", () => {
  assert.deepEqual(connectionView(APPROVING, "email"), {
    button: "Connect Resend",
    failure: null,
    held: "Finish connecting Neon first.",
    kind: "ready",
  });
  assert.deepEqual(connectionView(APPROVING, "vercel"), { kind: "connected" });
});

it("says why one failed beside that one alone", () => {
  const failed: Connections = {
    connected: [],
    connecting: { kind: "failed", reason: "nobody approved it", service: "email" },
  };

  assert.partialDeepStrictEqual(connectionView(failed, "email"), {
    button: "Try again",
    failure: "nobody approved it",
  });
  assert.partialDeepStrictEqual(connectionView(failed, "stripe"), {
    button: "Connect Stripe",
    failure: null,
  });
});
