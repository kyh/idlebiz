import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseDoc } from "../store/frontmatter.ts";
import { bundledSkillsDir } from "./bundled-skills.ts";
import { TOOL_NAMES } from "../tool-specs.ts";

const SKILLS = path.join(bundledSkillsDir(), ".agents/skills");

const shipped = readdirSync(SKILLS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

describe("IdleBiz's bundled skills", () => {
  for (const name of shipped) {
    it(`${name} is one both runners load as written`, () => {
      const { body, fields } = parseDoc(readFileSync(path.join(SKILLS, name, "SKILL.md"), "utf-8"));
      assert.equal(fields.name, name);
      assert.match(String(fields.description ?? ""), /^.{1,1024}$/u);
      assert.ok(!("allowed-tools" in fields));
      assert.ok(!body.includes("!`"));
    });
  }
});

describe("what the skills say of the tools", () => {
  const prose = shipped
    .map((name) => readFileSync(path.join(SKILLS, name, "SKILL.md"), "utf-8"))
    .join("\n");

  it("names only tools there are", () => {
    const words = new Set(prose.match(/\b(?:[a-z]+_)+[a-z]+\b/gu));
    const verbs = [
      "read",
      "send",
      "open",
      "measure",
      "kill",
      "create",
      "set",
      "sell",
      "ask",
      "note",
    ];
    const calls = [...words].filter((w) => verbs.includes(w.split("_")[0] ?? ""));
    assert.deepEqual(
      calls.filter((w) => !TOOL_NAMES.some((name) => name === w)),
      [],
    );
  });
});

describe("checking-who-paid", () => {
  const text = readFileSync(path.join(SKILLS, "checking-who-paid", "SKILL.md"), "utf-8").replaceAll(
    /\s+/gu,
    " ",
  );

  it("has a key of the product's own the founder makes read a paid session on the link", () => {
    assert.ok(
      text.includes(
        'only `payment_status` `"paid"` on the id create_payment_link answered with unlocks',
      ),
    );
    assert.ok(
      text.includes(
        "Create restricted key, in live mode unless create_payment_link said Stripe is in test mode; start from no permissions, set only Checkout Sessions to Read, then Create key",
      ),
    );
    assert.ok(text.includes("set_env as `STRIPE_CHECKOUT_READ_KEY`"));
  });

  it("reads a purchase from Stripe once, then trusts a signed cookie, keeping a payment still clearing", () => {
    assert.ok(text.includes("Ask Stripe once per purchase"));
    assert.ok(text.includes("keep it with set_env too"));
    assert.ok(text.includes('createHmac("sha256", secret)'));
    assert.ok(text.includes('if (res === null || !res.ok) return "retry";'));
    assert.ok(text.includes('return session.status === "complete" ? "processing" : "refused";'));
    assert.ok(text.includes('A Stripe 429 or 5xx means ask again later, never "not paid".'));
  });

  it("says a paid session id unlocks for whoever holds it, and how to tie a purchase to one buyer", () => {
    assert.ok(text.includes("anyone who has one unlocks"));
    assert.ok(text.includes("nothing may show, log or link it"));
    assert.ok(text.includes("`customer_details.email`"));
  });
});
