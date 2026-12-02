import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_FOUNDER_SEED } from "./domain.ts";
import { founderChoices, SHEET_COUNT, sheetForSeed } from "./character-seed.ts";

describe("sheetForSeed", () => {
  for (const [seed, sheet] of [
    [DEFAULT_FOUNDER_SEED, 19],
    ["e2e-founder", 11],
    ["e2e-ada", 19],
    ["e2e-bo", 2],
    ["engineer-Ada-lq3k9x", 8],
    ["designer-Zoë-m1-0", 7],
    ["🙂", 11],
    ["", 13],
  ] as const) {
    it(`hashes ${JSON.stringify(seed)} to sheet ${sheet}`, () => {
      assert.equal(sheetForSeed(seed), sheet);
    });
  }

  it("pins the sheet a pinning seed names", () => {
    assert.equal(sheetForSeed("employee-sheet:1"), 1);
    assert.equal(sheetForSeed("employee-sheet:07"), 7);
    assert.equal(sheetForSeed(`employee-sheet:${SHEET_COUNT}`), SHEET_COUNT);
  });

  it("hashes a pinning seed past the sheets like any other", () => {
    assert.equal(sheetForSeed("employee-sheet:0"), 19);
    assert.equal(sheetForSeed(`employee-sheet:${SHEET_COUNT + 1}`), 4);
  });
});

describe("founderChoices", () => {
  it("spreads the looks on offer evenly across the sheets", () => {
    assert.deepEqual(founderChoices(6), [
      "employee-sheet:1",
      "employee-sheet:4",
      "employee-sheet:7",
      "employee-sheet:10",
      "employee-sheet:13",
      "employee-sheet:16",
    ]);
  });

  it("offers each sheet once when asked for more looks than there are", () => {
    const every = founderChoices(SHEET_COUNT + 5);
    assert.equal(every.length, SHEET_COUNT);
    assert.equal(new Set(every.map(sheetForSeed)).size, SHEET_COUNT);
  });
});
