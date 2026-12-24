import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ConnectedService, Connecting } from "@repo/domain/connections";
import { waitFor } from "@repo/test-support/wait-for";
import { getSecret } from "../vault/vault.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";
import { freshSave } from "../test-support/save.ts";
import { fakeStripeCli } from "../test-support/stripe-cli.ts";
import { createConnections } from "./connect.ts";

interceptNetwork();

freshSave();

const cli = fakeStripeCli();

const SIGN_IN = {
  code: "BROWSER_AUTH_REQUIRED",
  details: {
    browser_url: "https://dashboard.stripe.com/sign-in",
    verification_code: "calm-blue-sky",
  },
};

const VERCEL_PAGE = "https://vercel.com/oauth/authorize?state=1";

const APPROVE_VERCEL = {
  code: "BROWSER_AUTH_REQUIRED",
  details: { redirect_url: VERCEL_PAGE },
};

const SLOW_CLI_MS = 10_000;

const founder = () => {
  const moves: Connecting[] = [];
  const opened: string[] = [];
  const connected: ConnectedService[] = [];

  const connections = createConnections({
    askAgainMs: 1,
    changed: ({ connecting }) => moves.push(connecting),
    connected: (service) => connected.push(service),
    open: (url) => {
      opened.push(url);

      return Promise.resolve();
    },
  });

  const settled = () =>
    waitFor(
      () => {
        const { kind } = connections.status().connecting;
        assert.ok(kind === "idle" || kind === "failed");
      },
      { timeout: SLOW_CLI_MS },
    );

  return { connected, connections, moves, opened, settled };
};

const takingKeys = (refused: readonly string[] = []) => {
  answerFetch((_url, init) => {
    const key = new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? "";

    return refused.includes(key)
      ? Response.json({ message: "unknown key" }, { status: 401 })
      : Response.json({ data: [] });
  });
};

describe("connecting an account", () => {
  it("has the founder sign in to Stripe, then approve at the provider, opening each page once", async () => {
    cli.refuse("init", SIGN_IN, SIGN_IN);
    cli.refuse("link vercel", APPROVE_VERCEL);
    const { connected, connections, moves, opened, settled } = founder();

    connections.connect("vercel");
    await settled();

    assert.deepEqual(
      moves.map(({ kind }) => kind),
      ["preparing", "approval", "finishing", "approval", "finishing", "idle"],
    );
    assert.partialDeepStrictEqual(moves[1], { at: "stripe", code: "calm-blue-sky" });
    assert.partialDeepStrictEqual(moves[3], { at: "vercel", code: null, url: VERCEL_PAGE });
    assert.deepEqual(opened, ["https://dashboard.stripe.com/sign-in", VERCEL_PAGE]);
    assert.deepEqual(connected, ["vercel"]);
    assert.deepEqual(connections.status().connected, ["vercel"]);
    assert.ok(!cli.calls().some((call) => call.startsWith("add")));
  });

  it("keeps the keys Stripe hands over for mail and for charging", async () => {
    takingKeys();
    const { connections, settled } = founder();

    connections.connect("email");
    await settled();
    connections.connect("stripe");
    await settled();

    assert.equal(getSecret("RESEND_API_KEY"), "re_mail_0");
    assert.equal(getSecret("STRIPE_SECRET_KEY"), "rk_live_charging0");
    assert.deepEqual(connections.status().connected, ["stripe", "email"]);
    assert.ok(!cli.calls().some((call) => call.startsWith("link stripe")));
  });

  it("gets another key when the one held is turned away", async () => {
    takingKeys(["re_mail_0"]);
    const { connections, settled } = founder();

    connections.connect("email");
    await settled();

    assert.equal(getSecret("RESEND_API_KEY"), "re_mail_1");
  });

  it("says why one failed, and tells nothing it is connected", async () => {
    cli.refuse("link neon", { code: "ACCOUNT_NOT_ELIGIBLE", message: "Finish setting up Stripe" });
    const { connected, connections, settled } = founder();

    connections.connect("neon");
    await settled();

    assert.deepEqual(connections.status(), {
      connected: [],
      connecting: { kind: "failed", reason: "Finish setting up Stripe", service: "neon" },
    });
    assert.deepEqual(connected, []);

    connections.cancel();
    assert.equal(connections.status().connecting.kind, "idle");
  });

  it("opens no address but an https one", async () => {
    cli.refuse("link vercel", {
      code: "BROWSER_AUTH_REQUIRED",
      details: { redirect_url: "file:///Applications/Calculator.app" },
    });
    const { connections, opened, settled } = founder();

    connections.connect("vercel");
    await settled();

    assert.equal(connections.status().connecting.kind, "failed");
    assert.deepEqual(opened, []);
  });

  it("connects one at a time, and stops waiting once the founder cancels", async () => {
    cli.refuse("init", ...Array.from({ length: 200 }, () => SIGN_IN));
    const { connected, connections, settled } = founder();

    connections.connect("vercel");
    assert.throws(() => connections.connect("neon"), /finish or cancel it first/u);
    await waitFor(() => assert.equal(connections.status().connecting.kind, "approval"), {
      timeout: SLOW_CLI_MS,
    });
    connections.cancel();
    await settled();

    assert.deepEqual(connections.status(), { connected: [], connecting: { kind: "idle" } });
    assert.deepEqual(connected, []);
  });

  for (const [service, secret] of [
    ["stripe", "STRIPE_SECRET_KEY"],
    ["email", "RESEND_API_KEY"],
  ] as const) {
    it(`saves no key for ${service} once cancelled while its key is checked`, async () => {
      const { connected, connections } = founder();

      answerFetch(() => {
        connections.cancel();

        return Response.json({ data: [] });
      });

      connections.connect(service);
      await connections.ended();

      assert.equal(getSecret(secret), null);
      assert.deepEqual(connections.status().connecting, { kind: "idle" });
      assert.deepEqual(connected, []);
    });
  }
});
