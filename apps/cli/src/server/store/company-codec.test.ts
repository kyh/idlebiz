import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sharedDir } from "../paths.ts";
import type { Company } from "@repo/domain/domain";
import { SAVE_FORMAT, SaveFormatError, companyToDoc, docToCompany } from "./company-codec.ts";
import { parseDoc, serializeDoc } from "./frontmatter.ts";
import type { FrontmatterDoc } from "./frontmatter.ts";
import { tempSave } from "../test-support/save.ts";

tempSave();

const acme: Company = {
  autopilot: true,
  budget: { capUsd: 20, mode: "capped" },
  businessType: "software",
  createdAt: 1_699_000_000_000,
  founderName: "Ada",
  founderSpriteSeed: "s",
  id: "acme",
  leaderId: "lead",
  maxAgents: 12,
  mission: "A to-do app that plans itself.",
  name: "Acme",
  revenueUsd: null,
  ships: 0,
  spentUsd: 0,
  standingSignOffs: [],
  users: null,
  workspaceDir: sharedDir(),
};

const written = (co: Company) => serializeDoc(companyToDoc(co));

const refusalOf = (doc: FrontmatterDoc) => {
  try {
    docToCompany(doc);

    return null;
  } catch (error) {
    if (error instanceof SaveFormatError) {
      return error;
    }

    throw error;
  }
};

describe("company codec", () => {
  for (const co of [acme, { ...acme, mission: null }] satisfies Company[]) {
    it("round-trips a mission or its absence", () => {
      assert.deepEqual(docToCompany(parseDoc(written(co))), co);
    });
  }

  for (const { standingSignOffs } of [
    { standingSignOffs: ["deploy"] },
    { standingSignOffs: ["payments"] },
    { standingSignOffs: ["deploy", "payments"] },
  ] satisfies { standingSignOffs: Company["standingSignOffs"] }[]) {
    it(`round-trips standing sign-offs ${JSON.stringify(standingSignOffs)}`, () => {
      const co = { ...acme, standingSignOffs };
      assert.deepEqual(docToCompany(parseDoc(written(co))), co);
    });
  }

  for (const mission of [null, ""]) {
    it(`writes no description and no mission line for mission ${JSON.stringify(mission)}`, () => {
      const text = written({ ...acme, mission });
      assert.ok(!text.includes("description:"));
      assert.equal(text.trimEnd().endsWith("# Acme"), true);
    });
  }

  for (const { format, writtenBy } of [
    { format: SAVE_FORMAT - 1, writtenBy: "pre-release" },
    { format: SAVE_FORMAT + 1, writtenBy: "newer" },
  ]) {
    it(`refuses a save stamped format ${format} as a ${writtenBy} build's`, () => {
      const doc = parseDoc(written(acme));
      doc.metadata.format = format;
      assert.equal(refusalOf(doc)?.writtenBy, writtenBy);
    });
  }

  it("refuses a save with no stamp as a pre-release build's", () => {
    const doc = parseDoc(written(acme));
    delete doc.metadata.format;
    assert.equal(refusalOf(doc)?.writtenBy, "pre-release");
  });
});
