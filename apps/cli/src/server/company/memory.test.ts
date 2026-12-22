import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { employeeMemoryDir } from "../paths.ts";
import { memoryPreamble } from "../prompts/memory.ts";
import { foundAcme, freshSave, hire } from "../test-support/save.ts";
import { memoryBrief } from "./memory.ts";

const root = freshSave();

const told = (id: string) => memoryPreamble(employeeMemoryDir(id), memoryBrief(id));

describe("an employee's memory", () => {
  it("opens their tasks in full, with their other files by name, and nobody else's", () => {
    foundAcme([hire("Priya"), hire("Mae")]);
    writeFileSync(path.join(employeeMemoryDir("priya"), "MEMORY.md"), "- Run the build first.\n");
    writeFileSync(path.join(employeeMemoryDir("priya"), "reddit.md"), "r");

    assert.match(
      told("priya"),
      /Other files in it: reddit\.md\n\n[^\n]*\n<MEMORY\.md>\n- Run the build first\.\n<\/MEMORY\.md>/u,
    );
    assert.match(told("mae"), /Other files in it: \(none\)\n\nMEMORY\.md: none yet\./u);
  });

  it("is never read through a link a run left in its place", () => {
    foundAcme([hire("Priya")]);
    const elsewhere = path.join(root, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(path.join(elsewhere, "MEMORY.md"), "the founder's");
    rmSync(employeeMemoryDir("priya"), { recursive: true });
    symlinkSync(elsewhere, employeeMemoryDir("priya"));

    assert.deepEqual(memoryBrief("priya"), { entries: [], memory: null });
  });
});
