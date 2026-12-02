import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { RefusalError } from "./refusal.ts";
import { getSecret, heldKeyIn, heldKeys, setSecret } from "./vault/vault.ts";
import {
  printfulCredential,
  printfulTokenStatus,
  removePrintfulToken,
  savePrintfulToken,
} from "./printful-token.ts";
import { tempSave } from "./test-support/save.ts";
import { keychainVault } from "./test-support/vault.ts";
import { answerFetch, failFetch, interceptNetwork } from "./test-support/network.ts";

interceptNetwork();

const root = tempSave();

const storeFile = path.join(root, "printful-store.json");
const TOKEN = "pf_founder_token_0000000000abcd";

let keychain = keychainVault();

beforeEach(() => {
  rmSync(storeFile, { force: true });
  keychain = keychainVault();
});

const ORDERS = { data: [{ name: "View and manage orders", value: "orders" }] };
const ONE_STORE = { data: [{ id: 42, name: "Acme Prints", type: "native" }] };

const printful = ({
  scopes = ORDERS,
  stores = ONE_STORE,
  status = 200,
}: {
  scopes?: object;
  stores?: object;
  status?: number;
} = {}) => {
  const asked: { url: string; headers: Headers }[] = [];
  answerFetch((url: string, init?: RequestInit) => {
    asked.push({ headers: new Headers(init?.headers), url });
    const body = url.endsWith("/v2/oauth-scopes") ? scopes : stores;

    return Promise.resolve(Response.json(status === 200 ? body : { detail: "no" }, { status }));
  });

  return asked;
};

describe("saving the Printful token", () => {
  it("keeps a token that can place orders in one store, in the Keychain, and shows its last four and store", async () => {
    const asked = printful();

    await savePrintfulToken(TOKEN);

    assert.deepEqual(
      asked.map(({ url }) => url),
      ["https://api.printful.com/v2/oauth-scopes", "https://api.printful.com/v2/stores"],
    );
    assert.equal(asked[0]?.headers.get("authorization"), `Bearer ${TOKEN}`);
    assert.deepEqual(keychain.calls, [["PRINTFUL_TOKEN", TOKEN]]);
    assert.deepEqual(JSON.parse(readFileSync(storeFile, "utf-8")), { id: 42, name: "Acme Prints" });
    assert.deepEqual(printfulTokenStatus(), { last4: "abcd", state: "set", store: "Acme Prints" });
    assert.deepEqual(printfulCredential(), { storeId: 42, token: TOKEN });
  });

  it("holds the bare token from every deploy and reply, and never the store", async () => {
    printful();
    await savePrintfulToken(TOKEN);

    assert.equal(heldKeyIn(`const printful = "${TOKEN}";`), "PRINTFUL_TOKEN");
    assert.equal(heldKeyIn('{"id":42,"name":"Acme Prints"}'), null);
    assert.deepEqual(
      heldKeys().map(({ name }) => name),
      ["PRINTFUL_TOKEN"],
    );
  });

  describe("when the token can't be kept", () => {
    it("keeps no store without a token", async () => {
      printful();
      keychainVault({ refusing: "the Keychain refused" });

      await assert.rejects(savePrintfulToken(TOKEN), /the Keychain refused/u);

      assert.equal(existsSync(storeFile), false);
      assert.equal(getSecret("PRINTFUL_TOKEN"), null);
      assert.deepEqual(printfulTokenStatus(), { state: "unset" });
    });

    it("keeps the token saved before with its own store", async () => {
      printful();
      await savePrintfulToken(TOKEN);
      printful({ stores: { data: [{ id: 7, name: "Other Prints", type: "native" }] } });
      keychainVault({ keys: { PRINTFUL_TOKEN: TOKEN }, refusing: "the Keychain refused" });

      await assert.rejects(
        savePrintfulToken("pf_other_token_00000000000wxyz"),
        /the Keychain refused/u,
      );

      assert.deepEqual(printfulCredential(), { storeId: 42, token: TOKEN });
      assert.deepEqual(printfulTokenStatus(), {
        last4: "abcd",
        state: "set",
        store: "Acme Prints",
      });
    });
  });

  for (const { said, status, why } of [
    { said: "which happens once one expires", status: 401, why: "a token Printful turns away" },
    { said: "Printful answered 500: no", status: 500, why: "a token Printful couldn't check" },
  ]) {
    it(`refuses ${why}, keeping the token saved before`, async () => {
      printful();
      await savePrintfulToken(TOKEN);
      printful({ status });

      const saving = savePrintfulToken("pf_mistyped_token_000000000000");

      await assert.rejects(saving, RefusalError);
      await assert.rejects(saving, ({ message }: Error) => message.includes(said));
      assert.equal(getSecret("PRINTFUL_TOKEN"), TOKEN);
    });
  }

  it("refuses a token that can only read orders", async () => {
    printful({ scopes: { data: [{ name: "View orders", value: "orders/read" }] } });
    await assert.rejects(savePrintfulToken(TOKEN), /"View and manage orders" scope/u);
    assert.deepEqual(printfulTokenStatus(), { state: "unset" });
  });

  for (const { said, stores } of [
    { said: "reaches no Printful store", stores: { data: [] } },
    {
      said: "reaches 2 Printful stores",
      stores: {
        data: [
          { id: 1, name: "Etsy", type: "etsy" },
          { id: 2, name: "API", type: "native" },
        ],
      },
    },
    {
      said: "reaches 30 Printful stores",
      stores: { data: [{ id: 1, name: "A", type: "native" }], paging: { total: 30 } },
    },
  ]) {
    it(`refuses a token that ${said}`, async () => {
      printful({ stores });
      await assert.rejects(savePrintfulToken(TOKEN), (error: Error) =>
        error.message.includes(said),
      );
      assert.deepEqual(printfulTokenStatus(), { state: "unset" });
    });
  }

  it("refuses a token while Printful is out of reach, saving nothing", async () => {
    failFetch();
    await assert.rejects(
      savePrintfulToken(TOKEN),
      /Printful couldn't be reached \(fetch failed\) — nothing was saved; try again\./u,
    );
    assert.deepEqual(printfulTokenStatus(), { state: "unset" });
  });

  for (const { token, what } of [
    { token: "short", what: "a token cut short" },
    { token: "pf founder token with spaces", what: "a token with spaces" },
    { token: "pf_founder_token​000000000", what: "a token with an invisible character" },
  ]) {
    it(`refuses ${what} without asking Printful or echoing it`, async () => {
      const asked = printful();
      const saving = savePrintfulToken(token);
      await assert.rejects(saving, /That isn't a Printful token/u);
      await assert.rejects(saving, ({ message }: Error) => !message.includes(token));
      assert.deepEqual(asked, []);
    });
  }
});

describe("removing the Printful token", () => {
  it("forgets the token and its store, and leaves the Stripe key", async () => {
    printful();
    await savePrintfulToken(TOKEN);
    await setSecret("STRIPE_SECRET_KEY", "sk_live_founder");

    await removePrintfulToken();

    assert.deepEqual(printfulTokenStatus(), { state: "unset" });
    assert.equal(printfulCredential(), null);
    assert.equal(existsSync(storeFile), false);
    assert.equal(getSecret("STRIPE_SECRET_KEY"), "sk_live_founder");
  });

  it("counts a token without its store as none", async () => {
    await setSecret("PRINTFUL_TOKEN", TOKEN);
    assert.deepEqual(printfulTokenStatus(), { state: "unset" });
    assert.equal(printfulCredential(), null);
  });

  it("counts a store without its token as none", () => {
    writeFileSync(storeFile, JSON.stringify({ id: 42, name: "Acme Prints" }));
    assert.deepEqual(printfulTokenStatus(), { state: "unset" });
    assert.equal(printfulCredential(), null);
  });
});
