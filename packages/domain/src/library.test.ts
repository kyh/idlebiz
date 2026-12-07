import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LibraryPathSchema, noteFileName, planProgress } from "./library.ts";

describe("planProgress", () => {
  it("counts ticked items over every checklist item", () => {
    const plan =
      "# Plan\n\n- [x] Brand\n- [ ] Landing page\n  * [X] nested and ticked\n- plain bullet\n";

    assert.deepEqual(planProgress(plan), { done: 2, total: 3 });
  });

  it("reads a plan with no checklist as no progress at all", () => {
    assert.equal(planProgress("# Plan\n\nShip something."), null);
  });
});

describe("noteFileName", () => {
  it("names a note by its title's words", () => {
    assert.equal(noteFileName("Pricing — what we charge & why!"), "pricing-what-we-charge-why.md");
  });

  it("names a title with no word a plain note", () => {
    assert.equal(noteFileName("✨✨"), "note.md");
  });
});

describe("LibraryPathSchema", () => {
  it("takes a file up to two folders down", () => {
    for (const ok of ["brand.md", "research/competitors.md", "a/b/c.txt"]) {
      assert.equal(LibraryPathSchema.safeParse(ok).success, true, ok);
    }
  });

  it("refuses a path that climbs out, hides, goes deeper or names the root", () => {
    for (const bad of [
      "../secret",
      "/etc/passwd",
      ".env",
      "a/.git/config",
      "a/b/c/d.md",
      "",
      "a//b",
    ]) {
      assert.equal(LibraryPathSchema.safeParse(bad).success, false, bad);
    }
  });
});
