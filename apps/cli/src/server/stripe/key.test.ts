import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { RefusalError } from "../refusal.ts";
import { getSecret, setSecret } from "../vault/vault.ts";
import { noteStripeRead, removeStripeKey, saveStripeKey, stripeKeyStatus } from "./key.ts";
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

const stripe = (answer: (url: string) => Promise<Response>) => {
  const asked: { url: string; auth: string | null; method: string }[] = [];
  answerFetch((url: string, init?: RequestInit) => {
    asked.push({
      auth: new Headers(init?.headers).get("authorization"),
      method: init?.method ?? "GET",
      url,
    });

    return answer(url);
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

const refused = (status: number) => () =>
  Promise.resolve(
    Response.json({ error: { message: "no", type: "invalid_request_error" } }, { status }),
  );

describe("saving the charging key", () => {
  it("keeps a key Stripe takes in the Keychain, and tells the renderer only its last four and mode", async () => {
    const asked = stripe(listed);

    await saveStripeKey("sk_live_founder1234");

    assert.deepEqual(asked, [
      {
        auth: "Bearer sk_live_founder1234",
        method: "GET",
        url: "https://api.stripe.com/v1/payment_links?limit=1",
      },
    ]);
    assert.deepEqual(keychain.calls, [["STRIPE_SECRET_KEY", "sk_live_founder1234"]]);
    assert.equal(getSecret("STRIPE_SECRET_KEY"), "sk_live_founder1234");
    assert.deepEqual(stripeKeyStatus(), { last4: "1234", livemode: true, state: "set" });
  });

  it("reads test mode off a secret or restricted key", async () => {
    stripe(listed);

    await saveStripeKey("rk_test_restricted9876");
    assert.deepEqual(stripeKeyStatus(), { last4: "9876", livemode: false, state: "set" });

    await saveStripeKey("sk_test_founder5555");
    assert.deepEqual(stripeKeyStatus(), { last4: "5555", livemode: false, state: "set" });
  });

  for (const { said, status, why } of [
    { said: "doesn't recognise this key", status: 401, why: "a key Stripe doesn't know" },
    {
      said: "won't let this key make payment links",
      status: 403,
      why: "a restricted key that can't make payment links",
    },
    {
      said: "Stripe couldn't check this key (no)",
      status: 500,
      why: "a key Stripe couldn't check",
    },
  ]) {
    it(`refuses ${why}, keeping the key saved before`, async () => {
      stripe(listed);
      await saveStripeKey("sk_live_saved0001");
      stripe(refused(status));

      const saving = saveStripeKey("sk_live_mistyped0002");

      await assert.rejects(saving, RefusalError);
      await assert.rejects(saving, ({ message }: Error) => message.includes(said));
      assert.equal(getSecret("STRIPE_SECRET_KEY"), "sk_live_saved0001");
    });
  }

  it("refuses a key while Stripe is out of reach, saving nothing", async () => {
    stripe(() => Promise.reject(new TypeError("fetch failed")));

    await assert.rejects(
      saveStripeKey("sk_live_founder1234"),
      /Stripe couldn't check this key \(fetch failed\) — nothing was saved; try again\./u,
    );
    assert.deepEqual(stripeKeyStatus(), { state: "unset" });
  });

  for (const { key, what } of [
    { key: "pk_live_publishable1234", what: "a publishable key" },
    { key: "whsec_signing1234", what: "a webhook secret" },
    { key: "sk_live_", what: "a key cut short" },
    { key: "sk_live_abc​def", what: "a key with an invisible character" },
    { key: "sk_live_abc\u0000def", what: "a key with a NUL" },
  ]) {
    it(`refuses ${what} without asking Stripe or echoing it`, async () => {
      const asked = stripe(listed);

      const saving = saveStripeKey(key);

      await assert.rejects(saving, /That isn't a secret key/u);
      await assert.rejects(saving, ({ message }: Error) => !message.includes(key));
      assert.deepEqual(asked, []);
      assert.deepEqual(stripeKeyStatus(), { state: "unset" });
    });
  }
});

describe("a charging key that can't read", () => {
  it("stays saved, shown as refused until a read Stripe takes", async () => {
    stripe((url) =>
      url.startsWith("https://api.stripe.com/v1/payment_links") ? listed() : refused(403)(),
    );

    await saveStripeKey("rk_live_chargesonly1234");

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

    const asked = stripe((url) =>
      url.startsWith("https://api.stripe.com/v1/payment_links") ? listed() : charges(),
    );

    await saveStripeKey("rk_live_grantedlater4321");
    assert.equal(await pulse(), "refused");

    charges = listed;
    await saveStripeKey("rk_live_grantedlater4321");
    assert.equal(stripeKeyStatus().state, "set");

    assert.equal(await pulse(), "accepted");
    assert.deepEqual(stripeKeyStatus(), { last4: "4321", livemode: true, state: "set" });
    assert.equal(asked.filter(({ url }) => url.includes("/v1/charges")).length, 2);
  });

  it("shows a key saved over a refused one as set", async () => {
    stripe(listed);
    await saveStripeKey("rk_live_chargesonly1234");
    noteStripeRead("rk_live_chargesonly1234", "refused");

    await saveStripeKey("rk_live_readstoo5678");

    assert.deepEqual(stripeKeyStatus(), { last4: "5678", livemode: true, state: "set" });
  });
});

describe("removing the charging key", () => {
  it("forgets it", async () => {
    stripe(listed);
    await saveStripeKey("sk_live_founder1234");

    await removeStripeKey();

    assert.deepEqual(stripeKeyStatus(), { state: "unset" });
    assert.equal(getSecret("STRIPE_SECRET_KEY"), null);
  });

  it("counts a key left blank in the file as none", async () => {
    await setSecret("STRIPE_SECRET_KEY", "");
    assert.deepEqual(stripeKeyStatus(), { state: "unset" });
  });
});
