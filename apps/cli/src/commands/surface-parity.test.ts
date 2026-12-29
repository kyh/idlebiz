import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { it } from "node:test";
import { callsIn, parityProblems } from "@repo/contract/surface-parity";
import type { SurfaceGaps } from "@repo/contract/surface-parity";
import { founderCommands } from "./founder.ts";
import { TOOL_VERBS } from "./tools.ts";

const WINDOW_ONLY = "Upkeep of the window itself, which a terminal has none of.";

const OPENS_A_FILE =
  "It opens Finder or a browser; the commands print the path or the URL to open.";

const GAPS: SurfaceGaps = {
  "app.copyText": WINDOW_ONLY,
  "app.fault": WINDOW_ONLY,
  "app.takeOpening": WINDOW_ONLY,
  "company.openPath": OPENS_A_FILE,
  "company.takeDigest":
    "Reading it spends it, so the window would never show it: ships and watch say what happened.",
  "employees.options": "The lines a dialogue offers to click; direct takes any words.",
  "products.open": OPENS_A_FILE,
  "save.openFolder": OPENS_A_FILE,
  "save.reset": "It deletes the company for good, so it stays behind the window's typed name.",
};

it("has the founder's commands call the whole contract, or says why not", () => {
  const calls = readdirSync(import.meta.dirname)
    .filter((file) => /^founder[\w-]*\.ts$/u.test(file))
    .flatMap((file) => callsIn(readFileSync(path.join(import.meta.dirname, file), "utf-8")));

  assert.deepEqual(parityProblems(GAPS, calls), []);
});

it("names no founder's command as a company tool, which would run in its place", () => {
  assert.deepEqual(
    Object.keys(founderCommands()).filter((verb) => TOOL_VERBS.has(verb)),
    [],
  );
});
