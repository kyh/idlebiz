import assert from "node:assert/strict";
import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, it } from "node:test";
import { z } from "zod";
import { parseJson } from "@repo/domain/json";
import type { JsonValue } from "@repo/domain/json";
import { RefusalError } from "../refusal.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";
import { freshSave } from "../test-support/save.ts";
import { fileVault } from "../test-support/vault.ts";
import {
  removeWhopKey,
  saveWhopKey,
  WHOP_PERMISSIONS,
  whopCredential,
  whopKeyStatus,
} from "./key.ts";
import { readLessonFile } from "./lesson-files.ts";
import { closeWhopOffer, openWhopOffer, sellOnWhop } from "./offers.ts";
import { whopMemberships, whopPayments } from "./sales.ts";

interceptNetwork();

const root = freshSave();

beforeEach(() => {
  fileVault();
});

const KEY = "whop_founder_key_0000000wxyz";
const CREDENTIAL = { accountId: "biz_acme", key: KEY };
const API = "https://api.whop.com/api/v1";
const BUCKET = "https://uploads.example.com/guide";

const refusedWith = (message: string, status: number) =>
  Response.json({ error: { message, type: "refused" } }, { status });

interface Call {
  method: string;
  path: string;
  body: JsonValue;
  idempotency: string | null;
}

const fakeWhop = (fail: Readonly<Record<string, () => Response>> = {}) => {
  const calls: Call[] = [];
  answerFetch((url, init) => {
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);

    if (url === BUCKET) {
      assert.equal(headers.get("authorization"), null);
      calls.push({ body: z.string().parse(init.body), idempotency: null, method, path: "bucket" });

      return new Response("");
    }

    assert.ok(url.startsWith(API));
    assert.equal(headers.get("authorization"), `Bearer ${KEY}`);
    const { pathname } = new URL(url);
    const at = pathname.replace("/api/v1", "");
    const text = z.string().catch("").parse(init.body);

    calls.push({
      body: text === "" ? null : parseJson(text),
      idempotency: headers.get("idempotency-key"),
      method,
      path: at,
    });

    const failed = fail[`${method} ${at}`]?.();

    if (failed !== undefined) {
      return failed;
    }

    const answers = new Map<string, JsonValue>(
      Object.entries({
        "GET /files/file_1": { upload_status: "ready" },
        "PATCH /variants/plan_1": { stock: 0, unlimited_stock: false },
        "POST /course_chapters": { id: "chap_1" },
        "POST /course_lessons": { id: "lesn_1" },
        "POST /courses": { id: "cors_1" },
        "POST /experiences": { id: "exp_1" },
        "POST /files": { id: "file_1", upload_headers: { "X-Kind": "pdf" }, upload_url: BUCKET },
        "POST /products": { id: "prod_1" },
        "POST /variants": { id: "plan_1", purchase_url: "https://whop.com/checkout/plan_1" },
      }),
    );

    return Response.json(answers.get(`${method} ${at}`) ?? {});
  });

  return calls;
};

const GUIDE = { data: Buffer.from("the guide"), name: "guide.pdf", sha256: "0" };

const OFFER = {
  affiliatePercent: null,
  cents: 1900,
  credential: CREDENTIAL,
  description: null,
  every: null,
  lessons: [{ content: "# Read me", files: [GUIDE], title: "Start here" }],
  name: "The guide",
} as const;

const steps = (calls: readonly Call[]) => calls.map(({ method, path: at }) => `${method} ${at}`);

const bodyOf = (calls: readonly Call[], method: string, at: string) =>
  calls.find((call) => call.method === method && call.path === at)?.body;

describe("sellOnWhop", () => {
  it("uploads all a buyer gets before anything can be bought", async () => {
    const calls = fakeWhop();

    assert.deepEqual(await sellOnWhop(OFFER), {
      kind: "made",
      productId: "prod_1",
      url: "https://whop.com/checkout/plan_1",
      variantId: "plan_1",
    });
    assert.deepEqual(steps(calls), [
      "POST /products",
      "POST /experiences",
      "POST /courses",
      "POST /course_chapters",
      "POST /course_lessons",
      "POST /files",
      "PUT bucket",
      "GET /files/file_1",
      "PATCH /course_lessons/lesn_1",
      "POST /experiences/exp_1/attach",
      "PATCH /products/prod_1",
      "POST /variants",
    ]);
    assert.equal(calls.find(({ path: at }) => at === "bucket")?.body, "the guide");
    assert.deepEqual(bodyOf(calls, "PATCH", "/course_lessons/lesn_1"), {
      attachments: [{ id: "file_1" }],
      visibility: "visible",
    });
  });

  it("charges once, or a whole period at a time from the first day", async () => {
    const once = fakeWhop();
    await sellOnWhop(OFFER);
    assert.partialDeepStrictEqual(bodyOf(once, "POST", "/variants"), {
      billing_type: "one_time",
      initial_price: 19,
    });

    const monthly = fakeWhop();
    await sellOnWhop({ ...OFFER, every: "month" });
    assert.partialDeepStrictEqual(bodyOf(monthly, "POST", "/variants"), {
      billing_period: 30,
      billing_type: "renewal",
      initial_price: 0,
      renewal_price: 19,
    });
  });

  it("pays affiliates nothing unless told what share, over Whop's own 30%", async () => {
    const calls = fakeWhop();
    await sellOnWhop(OFFER);
    assert.partialDeepStrictEqual(bodyOf(calls, "POST", "/products"), {
      global_affiliate_status: "disabled",
      member_affiliate_status: "disabled",
    });
  });

  it("takes down what it made when a later step fails, so half a product is never sold", async () => {
    const calls = fakeWhop({
      "POST /experiences/exp_1/attach": () => refusedWith("no such experience", 422),
    });

    assert.deepEqual(await sellOnWhop(OFFER), {
      kind: "failed",
      left: null,
      reason: "no such experience",
    });
    assert.deepEqual(steps(calls).slice(-2), [
      "DELETE /experiences/exp_1",
      "DELETE /products/prod_1",
    ]);
    assert.ok(!steps(calls).includes("POST /variants"));
  });

  it("leaves nothing that sells when the answer to its price is lost", async () => {
    const calls = fakeWhop({ "POST /variants": () => new Response("", { status: 502 }) });

    assert.partialDeepStrictEqual(await sellOnWhop(OFFER), { kind: "failed", left: null });
    assert.partialDeepStrictEqual(bodyOf(calls, "POST", "/variants"), {
      stock: 0,
      unlimited_stock: false,
      visibility: "hidden",
    });
  });

  it("names what it could not take down", async () => {
    fakeWhop({
      "DELETE /products/prod_1": () => refusedWith("not now", 422),
      "POST /variants": () => refusedWith("price too low", 422),
    });

    assert.partialDeepStrictEqual(await sellOnWhop(OFFER), { kind: "failed", left: "prod_1" });
  });

  it("sends a create that got no answer again under the same key, so none is made twice", async () => {
    let failures = 1;

    const calls = fakeWhop({
      "POST /products": () => {
        failures -= 1;

        return failures === 0 ? new Response("", { status: 502 }) : Response.json({ id: "prod_1" });
      },
    });

    assert.partialDeepStrictEqual(await sellOnWhop(OFFER), { kind: "made" });
    const [first, second] = calls;
    assert.equal(second?.path, "/products");
    assert.ok(first?.idempotency);
    assert.equal(first.idempotency, second.idempotency);
  });
});

describe("openWhopOffer", () => {
  it("puts it on sale, asked again when Whop does not answer", async () => {
    let answers = 0;

    const calls = fakeWhop({
      "PATCH /variants/plan_1": () => {
        answers += 1;

        return answers === 1
          ? new Response("", { status: 503 })
          : Response.json({ stock: null, unlimited_stock: true });
      },
    });

    assert.deepEqual(await openWhopOffer(KEY, "plan_1"), { kind: "ok", value: true });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1]?.body, { unlimited_stock: true, visibility: "visible" });
  });
});

describe("closeWhopOffer", () => {
  it("leaves none to buy", async () => {
    const calls = fakeWhop();
    assert.deepEqual(await closeWhopOffer(KEY, "plan_1"), { kind: "ok", value: true });
    assert.deepEqual(bodyOf(calls, "PATCH", "/variants/plan_1"), {
      stock: 0,
      unlimited_stock: false,
      visibility: "archived",
    });
  });
});

const usd = (amount: string) => ({ amount, currency: "usd", decimals: 2 });

const listed = (data: JsonValue[]) =>
  Response.json({ data, page_info: { end_cursor: null, has_next_page: false } });

describe("whopPayments", () => {
  it("reads what the company kept: no sales tax, no refund, no other currency", async () => {
    const payment = {
      created_at: "2026-12-20T00:00:00.000Z",
      customer_email: "ada@example.com",
      membership_id: "mem_1",
      paid_at: "2026-12-21T00:00:00.000Z",
      refunded_amount: null,
      tax: { amount: usd("0.00"), refunded_amount: null },
      total: usd("19.00"),
    };

    answerFetch((url) => {
      const { searchParams } = new URL(url);
      assert.equal(searchParams.get("account_id"), "biz_acme");
      assert.equal(searchParams.get("product_id"), "prod_1");
      assert.equal(searchParams.get("status"), "paid");

      return listed([
        {
          ...payment,
          id: "pay_taxed",
          refunded_amount: usd("10.80"),
          tax: { amount: usd("1.52"), refunded_amount: usd("0.80") },
          total: usd("20.52"),
        },
        { ...payment, id: "pay_euro", total: { amount: "19.00", currency: "eur" } },
        { ...payment, id: "pay_first", paid_at: "2026-12-20T12:00:00.000Z" },
      ]);
    });

    const read = await whopPayments(CREDENTIAL, "prod_1");
    assert.equal(read.kind, "ok");
    assert.deepEqual(
      read.value.map(({ id, keptCents, paidCents }) => [id, paidCents, keptCents]),
      [
        ["pay_first", 1900, 1900],
        ["pay_taxed", 1900, 900],
        ["pay_euro", 0, 0],
      ],
    );
  });

  it("follows every page", async () => {
    answerFetch((url) => {
      const after = new URL(url).searchParams.get("after");
      const row = { created_at: "2026-12-20T00:00:00.000Z", total: usd("1.00") };

      return Response.json(
        after === null
          ? {
              data: [{ ...row, id: "pay_1" }],
              page_info: { end_cursor: "c1", has_next_page: true },
            }
          : {
              data: [{ ...row, id: "pay_2" }],
              page_info: { end_cursor: null, has_next_page: false },
            },
      );
    });

    const read = await whopPayments(CREDENTIAL, "prod_1");
    assert.equal(read.kind === "ok" ? read.value.length : 0, 2);
  });
});

describe("whopMemberships", () => {
  it("says when each stops, and nothing for one that renews", async () => {
    const until = "2027-01-20T00:00:00.000Z";
    answerFetch(() =>
      listed([
        { cancel_at_period_end: false, current_period_end: until, id: "mem_on", status: "active" },
        { cancel_at_period_end: true, current_period_end: until, id: "mem_off", status: "active" },
      ]),
    );

    assert.deepEqual(await whopMemberships(CREDENTIAL, "prod_1"), {
      kind: "ok",
      value: [
        { endsAt: null, id: "mem_on", latestInvoice: null, status: "active" },
        { endsAt: Date.parse(until), id: "mem_off", latestInvoice: null, status: "active" },
      ],
    });
  });
});

const grantingWhop = (granted: (action: string) => boolean) => {
  answerFetch((url) => {
    const { pathname, searchParams } = new URL(url);

    if (pathname.endsWith("/accounts/me")) {
      return Response.json({ id: "biz_acme", title: "Acme Guides" });
    }

    assert.equal(searchParams.get("resource_id"), "biz_acme");
    const actions = (searchParams.get("actions") ?? "").split(",");

    return Response.json({
      data: actions.map((action) => ({ action, granted: granted(action) })),
    });
  });
};

describe("the Whop key", () => {
  it("keeps a key that can sell, with the account it sells as", async () => {
    grantingWhop(() => true);
    await saveWhopKey(KEY);
    assert.deepEqual(whopKeyStatus(), {
      account: "Acme Guides",
      last4: "wxyz",
      sandbox: false,
      state: "set",
    });
    assert.deepEqual(whopCredential(), CREDENTIAL);

    await removeWhopKey();
    assert.deepEqual(whopKeyStatus(), { state: "unset" });
  });

  it("names what a key lacks, and keeps nothing", async () => {
    grantingWhop((action) => action !== "plan:create");
    await assert.rejects(saveWhopKey(KEY), /paste it again: plan:create\.$/u);
    assert.deepEqual(whopKeyStatus(), { state: "unset" });
  });

  it("asks Whop for each permission once", () => {
    assert.equal(new Set(WHOP_PERMISSIONS).size, WHOP_PERMISSIONS.length);
  });

  it("keeps nothing Whop turns away", async () => {
    answerFetch(() => refusedWith("Invalid API key", 401));
    await assert.rejects(saveWhopKey(KEY), /Whop doesn't take this key \(Invalid API key\)/u);
    assert.equal(whopCredential(), null);
  });
});

describe("readLessonFile", () => {
  const workspace = path.join(root, "workspace");

  const secret = path.join(root, "secret.txt");

  beforeEach(() => {
    mkdirSync(path.join(workspace, "guide"), { recursive: true });
    writeFileSync(path.join(workspace, "guide", "book.pdf"), "the book");
    writeFileSync(secret, "the founder's");
  });

  it("reads a plain file, with the digest the founder signs", async () => {
    const file = await readLessonFile(workspace, "guide/book.pdf", []);
    assert.equal(file.name, "book.pdf");
    assert.equal(file.data.toString(), "the book");
    assert.match(file.sha256, /^[0-9a-f]{64}$/u);
  });

  it("reads nothing outside the workspace, however it is reached", async () => {
    symlinkSync(secret, path.join(workspace, "link.txt"));
    symlinkSync(root, path.join(workspace, "up"));
    linkSync(secret, path.join(workspace, "hard.txt"));

    for (const file of [
      "link.txt",
      "up/secret.txt",
      "hard.txt",
      "../secret.txt",
      secret,
      "guide",
    ]) {
      await assert.rejects(readLessonFile(workspace, file, []), RefusalError, file);
    }
  });

  it("refuses a file that holds a kept key", async () => {
    writeFileSync(path.join(workspace, "notes.md"), `our key is ${KEY}`);
    await assert.rejects(
      readLessonFile(workspace, "notes.md", [{ kind: "held", name: "WHOP_API_KEY", value: KEY }]),
      /notes\.md holds the value of WHOP_API_KEY/u,
    );
  });
});
