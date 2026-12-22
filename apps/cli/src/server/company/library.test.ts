import { linkSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  addFounderNote,
  libraryBrief,
  libraryView,
  listLibrary,
  readLibraryFile,
} from "./library.ts";
import { BRIEF_FILE_MAX_BYTES } from "../lib/plain-files.ts";
import { companyDir, libraryDir, sharedDir } from "../paths.ts";
import { RefusalError } from "../refusal.ts";
import { foundAcme, freshSave } from "../test-support/save.ts";
import { libraryPreamble } from "../prompts/library.ts";

const root = freshSave();

const write = (rel: string, text: string) => {
  const file = path.join(libraryDir(), rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

beforeEach(() => {
  rmSync(sharedDir(), { force: true, recursive: true });
  mkdirSync(sharedDir(), { recursive: true });
});

describe("listLibrary", () => {
  it("lists nothing before the library is made", () => {
    assert.deepEqual(listLibrary(), []);
  });

  it("lists every plain file up to two folders down, by path", () => {
    write("brand.md", "# Acme");
    write("research/competitors.md", "x");
    write("research/2026/q4.md", "y");
    write("a/b/c/too-deep.md", "z");
    write(".hidden.md", "h");

    assert.deepEqual(
      listLibrary().map((e) => e.path),
      ["brand.md", "research/2026/q4.md", "research/competitors.md"],
    );
  });

  it("never lists a link, nor a hard link to a file kept elsewhere", () => {
    const secret = path.join(root, "secret.txt");
    writeFileSync(secret, "the founder's");
    mkdirSync(libraryDir(), { recursive: true });
    symlinkSync(secret, path.join(libraryDir(), "linked.md"));
    linkSync(secret, path.join(libraryDir(), "hard.md"));

    assert.deepEqual(listLibrary(), []);
  });

  it("lists nothing when the library itself is a link out of the workspace", () => {
    const elsewhere = path.join(root, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(path.join(elsewhere, "x.md"), "x");
    symlinkSync(elsewhere, libraryDir());

    assert.deepEqual(listLibrary(), []);
    assert.equal(readLibraryFile("x.md"), null);
  });
});

describe("readLibraryFile", () => {
  it("reads a file, trimmed", () => {
    write("brand.md", "\n# Acme\n\nWe sell joy.\n");
    assert.deepEqual(readLibraryFile("brand.md"), {
      cut: false,
      path: "brand.md",
      text: "# Acme\n\nWe sell joy.",
    });
  });

  it("cuts one past the bytes asked for, and says so", () => {
    write("plan.md", "a".repeat(BRIEF_FILE_MAX_BYTES + 5));
    assert.deepEqual(readLibraryFile("plan.md", BRIEF_FILE_MAX_BYTES), {
      cut: true,
      path: "plan.md",
      text: "a".repeat(BRIEF_FILE_MAX_BYTES),
    });
  });

  it("refuses a path out of the library, and a file reached through a linked folder", () => {
    const outside = path.join(root, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(outside, "x.md"), "x");
    mkdirSync(libraryDir(), { recursive: true });
    symlinkSync(outside, path.join(libraryDir(), "out"));

    assert.equal(readLibraryFile("../COMPANY.md"), null);
    assert.equal(readLibraryFile("out/x.md"), null);
    assert.equal(readLibraryFile("missing.md"), null);
  });
});

describe("libraryView and libraryBrief", () => {
  it("shows the plan's progress beside the files", () => {
    write("plan.md", "- [x] Brand\n- [ ] Launch");
    assert.deepEqual(libraryView().plan, { done: 1, total: 2 });
  });

  it("hands every run the brand, plan and lessons, and every file's path", () => {
    write("brand.md", "We are Acme.");
    write("lessons.md", "- Reddit brought readers, not buyers.");
    write("notes.md", "n");

    const brief = libraryBrief();
    assert.equal(brief.brand?.text, "We are Acme.");
    assert.equal(brief.lessons?.text, "- Reddit brought readers, not buyers.");
    assert.equal(brief.plan, null);
    assert.equal(brief.founder, null);
    assert.deepEqual(brief.entries, ["brand.md", "lessons.md", "notes.md"]);
  });
});

describe("what the founder brings", () => {
  it("reaches every run in full once the company is founded with it, and says so when it is not", () => {
    rmSync(companyDir(), { force: true, recursive: true });
    foundAcme([], { background: "Runs a woodworking Discord." });
    const told = libraryPreamble(libraryDir(), libraryBrief());
    assert.match(
      told,
      /<founder\.md>\n# Kai\n\n_From the founder\._\n\nRuns a woodworking Discord\./u,
    );

    rmSync(libraryDir(), { recursive: true });
    assert.match(libraryPreamble(libraryDir(), libraryBrief()), /founder\.md: none yet\./u);
  });
});

describe("addFounderNote", () => {
  it("keeps the note under its title's name, never over a file there", () => {
    assert.equal(addFounderNote({ text: "Charge $9.", title: "Pricing" }), "pricing.md");
    assert.equal(addFounderNote({ text: "Charge $12.", title: "Pricing" }), "pricing-2.md");
    assert.match(readLibraryFile("pricing.md")?.text ?? "", /Charge \$9\./u);
    assert.match(readLibraryFile("pricing-2.md")?.text ?? "", /From the founder/u);
  });

  it("refuses when the library is a link out of the workspace", () => {
    const elsewhere = path.join(root, "elsewhere-2");
    mkdirSync(elsewhere, { recursive: true });
    symlinkSync(elsewhere, libraryDir());

    assert.throws(() => addFounderNote({ text: "t", title: "T" }), RefusalError);
  });
});
