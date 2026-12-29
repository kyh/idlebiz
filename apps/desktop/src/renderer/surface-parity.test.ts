import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { it } from "node:test";
import { callsIn, parityProblems } from "@repo/contract/surface-parity";
import type { SurfaceGaps } from "@repo/contract/surface-parity";

const GAPS: SurfaceGaps = {};

it("has the window call the whole contract, or says why not", () => {
  const calls = readdirSync(import.meta.dirname, { encoding: "utf-8", recursive: true })
    .filter((file) => /(?<!\.test)\.tsx?$/u.test(file))
    .flatMap((file) => callsIn(readFileSync(path.join(import.meta.dirname, file), "utf-8")));

  assert.deepEqual(parityProblems(GAPS, calls), []);
});
