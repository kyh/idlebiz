import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { getSecret, setSecret } from "../vault/vault.ts";
import { noteStripeRead, removeStripeKey, keepStripeKey, stripeKeyStatus } from "./key.ts";
import { fetchRealMetrics, stripeCredential } from "../company/metrics.ts";
import { tempSave } from "../test-support/save.ts";
import { keychainVault } from "../test-support/vault.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";

interceptNetwork();

tempSave();

let keychain = keychainVault();

beforeEach(() => {
  keychain = keychainVault();
});

const stripe = (answer: (url: string, method: string) => Promise<Response>) => {
  const asked: { url: string; auth: string | null; method: string }[] = [];
  answerFetch((url: string, init?: RequestInit) => {
    asked.push({
      auth: new Headers(init?.headers).get("authorization"),
      method: init?.method ?? "GET",
      url,
    });

    return answer(url, init?.method ?? "GET");
  });

  return asked;
};

const pulse = async () => {
  const key = stripeCredential();
  const read = await fetchRealMetrics(key, [], []);

  if (key === null || read.stripe === null) {
    throw new Error("the saved key was not read");
  }

  noteStripeRead(key, read.stripe);

  return read.stripe;
};

const listed = () => Promise.resolve(Response.json({ data: [], has_more: false, object: "list" }));

const isProbe = (url: string) => /\/v1\/(?:payment_links|prices|products)/u.test(url);

const listedOr = (writes: () => Promise<Response>) => (_url: string, method: string) =>
  method === "GET" ? listed() : writes();

const refused = (status: number) => () =>
  Promise.resolve(
    Response.json({ error: { message: "no", type: "invalid_request_error" } }, { status }),
  );

describe("saving the charging key", () => {
  it("keeps a key Stripe takes in the Keychain, and tells the renderer only its last four and mode", async () => {
    const asked = stripe(listedOr(refused(400)));

    assert.deepEqual(await keepStripeKey("rk_live_founder1234"), { kind: "kept" });

    assert.deepEqual(
      asked.map(({ auth, method, url }) => [auth, method, new URL(url).pathname]),
      [
        ["Bearer rk_live_founder1234", "GET", "/v1/payment_links"],
        ["Bearer rk_live_founder1234", "POST", "/v1/payment_links"],
        ["Bearer rk_live_founder1234", "POST", "/v1/prices"],
        ["Bearer rk_live_founder1234", "POST", "/v1/products"],
      ],
    );
    assert.deepEqual(keychain.calls, [["STRIPE_SECRET_KEY", "rk_live_founder1234"]]);
    assert.equal(getSecret("STRIPE_SECRET_KEY"), "rk_live_founder1234");
    assert.deepEqual(stripeKeyStatus(), { last4: "1234", livemode: true, state: "set" });
  });

  it("reads test mode off a secret or restricted key", async () => {
    stripe(listed);

    await keepStripeKey("rk_test_restricted9876");
    assert.deepEqual(stripeKeyStatus(), { last4: "9876", livemode: false, state: "set" });

    await keepStripeKey("sk_test_founder5555");
    assert.deepEqual(stripeKeyStatus(), { last4: "5555", livemode: false, state: "set" });
  });

  for (const { kind, status } of [
    { kind: "refused", status: 401 },
    { kind: "refused", status: 403 },
    { kind: "down", status: 500 },
  ] as const) {
    it(`keeps the key saved before when Stripe answers ${status}`, async () => {
      stripe(listed);
      await keepStripeKey("sk_live_saved0001");
      stripe(refused(status));

      assert.partialDeepStrictEqual(await keepStripeKey("sk_live_next0002"), { kind });
      assert.equal(getSecret("STRIPE_SECRET_KEY"), "sk_live_saved0001");
    });
  }

  it("keeps nothing while Stripe can't say whether the key makes payment links", async () => {
    stripe(listedOr(refused(500)));

    assert.partialDeepStrictEqual(await keepStripeKey("rk_live_unsure1234"), { kind: "down" });
    assert.deepEqual(stripeKeyStatus(), { state: "unset" });
  });

  it("names what a key that only reads lacks to charge, keeping nothing", async () => {
    stripe(listedOr(refused(403)));

    assert.deepEqual(await keepStripeKey("rk_live_readsonly1234"), {
      kind: "down",
      reason:
        "The key Stripe made for IdleBiz can't make a payment link yet. In your Stripe Dashboard, under API keys, give it Write on Payment Links, Prices, Products, then connect again.",
    });
    assert.deepEqual(stripeKeyStatus(), { state: "unset" });
  });
});

describe("a charging key that can't read", () => {
  it("stays saved, shown as refused until a read Stripe takes", async () => {
    stripe((url) => (isProbe(url) ? listed() : refused(403)()));

    await keepStripeKey("rk_live_chargesonly1234");

    assert.equal(await pulse(), "refused");
    assert.deepEqual(stripeKeyStatus(), { last4: "1234", livemode: true, state: "refused" });

    noteStripeRead("rk_live_chargesonly1234", "unanswered");
    assert.equal(stripeKeyStatus().state, "refused");
    noteStripeRead("rk_live_chargesonly1234", "invoices-unanswered");
    assert.equal(stripeKeyStatus().state, "set");
    noteStripeRead("rk_live_chargesonly1234", "no-invoices");
    noteStripeRead("rk_live_chargesonly1234", "invoices-unanswered");
    assert.equal(stripeKeyStatus().state, "no-invoices");
    noteStripeRead("rk_live_chargesonly1234", "accepted");
    assert.deepEqual(stripeKeyStatus(), { last4: "1234", livemode: true, state: "set" });
  });

  it("reads a refused key afresh once it is saved again, since its grants are edited in place", async () => {
    let charges = refused(403);

    const asked = stripe((url) => (isProbe(url) ? listed() : charges()));

    await keepStripeKey("rk_live_grantedlater4321");
    assert.equal(await pulse(), "refused");

    charges = listed;
    await keepStripeKey("rk_live_grantedlater4321");
    assert.equal(stripeKeyStatus().state, "set");

    assert.equal(await pulse(), "accepted");
    assert.deepEqual(stripeKeyStatus(), { last4: "4321", livemode: true, state: "set" });
    assert.equal(asked.filter(({ url }) => url.includes("/v1/charges")).length, 2);
  });

  it("shows a key saved over a refused one as set", async () => {
    stripe(listed);
    await keepStripeKey("rk_live_chargesonly1234");
    noteStripeRead("rk_live_chargesonly1234", "refused");

    await keepStripeKey("rk_live_readstoo5678");

    assert.deepEqual(stripeKeyStatus(), { last4: "5678", livemode: true, state: "set" });
  });
});

describe("removing the charging key", () => {
  it("forgets it", async () => {
    stripe(listed);
    await keepStripeKey("sk_live_founder1234");

    await removeStripeKey();

    assert.deepEqual(stripeKeyStatus(), { state: "unset" });
    assert.equal(getSecret("STRIPE_SECRET_KEY"), null);
  });

  it("counts a key left blank in the file as none", async () => {
    await setSecret("STRIPE_SECRET_KEY", "");
    assert.deepEqual(stripeKeyStatus(), { state: "unset" });
  });
});
