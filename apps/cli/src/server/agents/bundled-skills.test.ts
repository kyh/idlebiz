import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { parseDoc } from "../store/frontmatter.ts";
import { bundledSkillsDir, layOutSkills } from "./bundled-skills.ts";
import { TOOL_NAMES } from "../tool-specs.ts";

const SKILLS = bundledSkillsDir();

const shipped = readdirSync(SKILLS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const textOf = (name: string, file = "SKILL.md") =>
  readFileSync(path.join(SKILLS, name, file), "utf-8");

const filesOf = (name: string) =>
  readdirSync(path.join(SKILLS, name), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(path.join(SKILLS, name), path.join(entry.parentPath, entry.name)),
    );

const MAX_DESCRIPTION = 500;

const MAX_SKILL_BYTES = 12 * 1024;

describe("IdleBiz's bundled skills", () => {
  for (const name of shipped) {
    it(`${name} is one both runners load as written`, () => {
      const { body, fields } = parseDoc(textOf(name));
      assert.equal(fields.name, name);
      assert.match(String(fields.description ?? ""), /\bUse it (?:when|whenever|before)\b/u);
      assert.ok(String(fields.description).length <= MAX_DESCRIPTION, "every run pays for it");
      assert.ok(!("allowed-tools" in fields));
      assert.ok(!body.includes("!`"));
    });

    it(`${name} keeps its detail in references a run opens only when it needs one`, () => {
      const text = textOf(name);
      assert.ok(Buffer.byteLength(text) <= MAX_SKILL_BYTES, "move detail to references/");
      const beside = filesOf(name).filter((file) => file !== "SKILL.md");
      const cited = [...new Set(text.match(/\breferences\/[\w-]+\.md\b/gu))];
      assert.deepEqual(beside.toSorted(), cited.toSorted());
    });
  }
});

describe("the skills as runs are handed them", () => {
  let base = "";

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), "idlebiz-skills-"));
  });

  afterEach(() => {
    rmSync(base, { force: true, recursive: true });
  });

  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
    writeFileSync(path.join(base, file), text);
  };

  const layOut = () => {
    layOutSkills(path.join(base, "source"), path.join(base, "runs"));
  };

  const laidOut = (file: string) => path.join(base, "runs/.agents", file);

  it("sit where codex looks, under a manifest claude takes as a plugin", () => {
    write("source/pricing/SKILL.md", "price it");
    write("source/pricing/references/fees.md", "fees");
    layOut();
    assert.equal(readFileSync(laidOut("skills/pricing/SKILL.md"), "utf-8"), "price it");
    assert.equal(readFileSync(laidOut("skills/pricing/references/fees.md"), "utf-8"), "fees");
    assert.match(
      readFileSync(laidOut(".claude-plugin/plugin.json"), "utf-8"),
      /"name": "idlebiz"/u,
    );
  });

  it("are what this version ships, with nothing an earlier one left", () => {
    write("source/pricing/SKILL.md", "old");
    write("source/dropped/SKILL.md", "gone soon");
    write("runs/theirs.md", "not IdleBiz's");
    layOut();
    write("source/pricing/SKILL.md", "new");
    rmSync(path.join(base, "source/dropped"), { recursive: true });
    layOut();
    assert.equal(readFileSync(laidOut("skills/pricing/SKILL.md"), "utf-8"), "new");
    assert.ok(!existsSync(laidOut("skills/dropped")));
    assert.ok(existsSync(path.join(base, "runs/theirs.md")), "it clears only what it laid out");
  });
});

describe("what the skills say of the tools", () => {
  const prose = shipped
    .flatMap((name) => filesOf(name).map((file) => textOf(name, file)))
    .join("\n");

  it("names only tools there are", () => {
    const words = new Set(prose.match(/\b(?:[a-z]+_)+[a-z]+\b/gu));

    const verbs = new Set(
      "read send open measure kill create set sell ask note find attach".split(" "),
    );

    const calls = [...words].filter((w) => verbs.has(w.split("_")[0] ?? ""));

    assert.deepEqual(
      calls.filter((w) => !TOOL_NAMES.some((name) => name === w)),
      [],
    );
  });
});

describe("checking-who-paid", () => {
  const text = textOf("checking-who-paid").replaceAll(/\s+/gu, " ");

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
    assert.ok(text.includes("nothing of the product's may show, log or link it"));
    assert.ok(text.includes("`customer_details.email`"));
  });

  it("lets a paid session in however often it comes, since IdleBiz mails it, and rechecks a subscription each day", () => {
    assert.ok(text.includes("never refuses one for having been used"));
    assert.ok(text.includes("`?unlock=retry`"));
    assert.ok(text.includes('const OPEN = new Set(["active", "trialing", "past_due"]);'));
    assert.ok(text.includes("needs Subscriptions: Read beside Checkout Sessions: Read"));
  });
});
