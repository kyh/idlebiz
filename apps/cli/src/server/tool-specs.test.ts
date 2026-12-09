import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shellWords } from "./test-support/shell-words.ts";
import {
  MAX_ENV_VALUE_BYTES,
  MAX_REQUEST_BYTES,
  TOOL_NAMES,
  TOOL_SPECS,
  commandOf,
  encodeRequest,
  toolAt,
  toolDocs,
  toolPath,
  verbOf,
} from "./tool-specs.ts";

describe("tool specs", () => {
  for (const name of TOOL_NAMES) {
    it(`${name} teaches a request its own body accepts`, () => {
      const spec = TOOL_SPECS[name];
      assert.equal(spec.body.safeParse(spec.example).success, true);
    });
  }

  for (const name of TOOL_NAMES) {
    it(`${name} refuses a key it does not know`, () => {
      const spec = TOOL_SPECS[name];
      assert.equal(spec.body.safeParse({ ...spec.example, extra: 1 }).success, false);
    });
  }

  it("gives only a users bet a landing path", () => {
    const { body, example } = TOOL_SPECS.open_bet;
    const landing = { ...example, landingPath: "/guides" };
    assert.equal(body.safeParse(landing).success, true);
    assert.equal(body.safeParse({ ...landing, metric: "revenue" }).success, false);
    assert.equal(body.safeParse({ ...example, metric: "revenue" }).success, true);
  });

  for (const [metric, target, floor] of [
    ["users", 1, "at least 10"],
    ["users", 9, "at least 10"],
    ["users", 10.5, "whole number"],
    ["revenue", 1, "at least $5.00"],
    ["revenue", 4.99, "at least $5.00"],
  ] as const) {
    it(`refuses a ${metric} target of ${target}, naming the floor`, () => {
      const { body, example } = TOOL_SPECS.open_bet;
      const parsed = body.safeParse({ ...example, metric, target });
      assert.equal(parsed.success, false);
      assert.ok(parsed.error?.issues[0]?.message.includes(floor));
    });
  }

  for (const [metric, target] of [
    ["users", 10],
    ["revenue", 5],
    ["revenue", 12.5],
  ] as const) {
    it(`takes a ${metric} target of ${target}`, () => {
      const { body, example } = TOOL_SPECS.open_bet;
      assert.equal(body.safeParse({ ...example, metric, target }).success, true);
    });
  }

  for (const amountUsd of [0.49, 10_000.01]) {
    it(`refuses a payment link of $${amountUsd}`, () => {
      const { body, example } = TOOL_SPECS.create_payment_link;
      assert.equal(body.safeParse({ ...example, amountUsd }).success, false);
    });
  }

  for (const [body, ok] of [
    [{ question: "Monthly or yearly?" }, true],
    [{ action: "Buy acme.dev", instructions: "Any registrar; send me the account email." }, true],
    [{ action: "Buy acme.dev", draft: "", instructions: "..." }, true],
    [{ action: "Buy acme.dev", draft: null, instructions: "..." }, true],
    [{ action: "Buy acme.dev" }, false],
    [{ action: "Buy acme.dev", instructions: "...", question: "Or not?" }, false],
  ] as const) {
    it(`takes ${JSON.stringify(body)} as an ask: ${String(ok)}`, () => {
      assert.equal(TOOL_SPECS.ask_boss.body.safeParse(body).success, ok);
    });
  }

  for (const body of [
    {},
    { action: "Buy acme.dev" },
    { action: "Buy", draft: 3, instructions: "..." },
  ]) {
    it(`answers ${JSON.stringify(body)} with the two shapes an ask takes`, () => {
      const parsed = TOOL_SPECS.ask_boss.body.safeParse(body);
      assert.ok(parsed.error?.issues[0]?.message.includes('{"action":"...","instructions":"..."}'));
    });
  }

  for (const [name, ok] of [
    ["OPENAI_API_KEY", true],
    ["_PRIVATE", true],
    ["openai_key", false],
    ["2FA_SECRET", false],
    ["OPENAI-KEY", false],
    ["VERCEL_URL", false],
    ["NOW_REGION", false],
    ["NODE_ENV", false],
    ["TZ", false],
    ["NEXT_PUBLIC_STRIPE_KEY", true],
    ["VITE_STRIPE_KEY", true],
  ] as const) {
    it(`takes ${name} as a variable to set: ${String(ok)}`, () => {
      const { body, example } = TOOL_SPECS.set_env;
      assert.equal(body.safeParse({ ...example, name }).success, ok);
    });
  }

  for (const unit of ["x", '"', "\\", "x\ny", "\u0001", "é", "😀"]) {
    it(`takes the longest set_env value of ${JSON.stringify(unit)} whose request still fits what a call may send, and no longer`, () => {
      const { body } = TOOL_SPECS.set_env;
      const unitBytes = Buffer.byteLength(encodeRequest(unit)) - 2;
      const longest = unit.repeat(Math.floor((MAX_ENV_VALUE_BYTES - 2) / unitBytes));
      const request = { name: "A".repeat(256), product: "product-slug", value: longest };
      assert.equal(body.safeParse(request).success, true);
      assert.ok(Buffer.byteLength(encodeRequest(request)) <= MAX_REQUEST_BYTES);
      const over = body.safeParse({ ...request, value: longest + unit });
      assert.equal(
        over.error?.issues[0]?.message,
        "value is at most 60 KiB written as JSON: UTF-8, where a quote, a backslash or a line break takes two bytes",
      );
    });
  }

  it("tells the lead each metric's floor", () => {
    assert.ok(toolDocs(true, true).includes("at least 10 users, a whole number, or $5.00"));
  });

  it("serves each tool at its own name and nothing at any other path", () => {
    assert.deepEqual(
      TOOL_NAMES.map((name) => toolAt(toolPath(name))),
      TOOL_NAMES,
    );
    assert.equal(toolAt("/v1/read-team-chat"), null);
    assert.equal(toolAt("/v1/nothing"), null);
    assert.equal(toolAt("/read_team_chat"), null);
  });

  it("shows the lead's tools to the lead alone", () => {
    assert.ok(!toolDocs(false, true).includes("**open_bet**"));
    assert.ok(toolDocs(false, true).includes("**delegate**"));
    assert.ok(toolDocs(false, true).includes("**deploy**"));
    assert.ok(toolDocs(false, true).includes("**create_payment_link**"));
    assert.ok(toolDocs(true, true).includes("**open_bet**"));
  });

  it("renders the call an agent can paste", () => {
    assert.ok(
      toolDocs(false, true).includes(
        `\`idlebiz ask-boss '{"action":"Post the launch thread on r/SideProject","draft":"...","instructions":"..."}'\``,
      ),
    );
    assert.ok(toolDocs(false, true).includes("`idlebiz read-team-chat`"));
  });

  for (const name of TOOL_NAMES) {
    it(`teaches ${name} as the words a shell hands the command`, () => {
      const body = JSON.stringify(TOOL_SPECS[name].example);
      assert.deepEqual(shellWords(commandOf(name)), [
        "idlebiz",
        verbOf(name),
        ...(body === "{}" ? [] : [body]),
      ]);
    });
  }
});
