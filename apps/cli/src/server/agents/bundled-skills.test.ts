import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseDoc } from "../store/frontmatter.ts";
import { bundledSkillsDir } from "./bundled-skills.ts";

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
