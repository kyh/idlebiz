import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { RefusalError } from "../refusal.ts";
import { TOOL_NAMES, commandOf } from "../tool-specs.ts";
import { deniesCommand, refuseDeniedTools } from "./claude-denies.ts";

const MESSAGE_TEAM = commandOf("message_team");

const settle = (file: string, deny: readonly string[]) => {
  writeFileSync(file, JSON.stringify({ permissions: { allow: ["Bash"], deny } }));
};

describe("deniesCommand", () => {
  for (const rule of [
    "Bash",
    "Bash(*)",
    "Bash(idlebiz:*)",
    "Bash(idlebiz *)",
    "Bash(idlebiz*)",
    "Bash(*team*)",
  ]) {
    it(`reads ${rule} as denying a company tool's command`, () => {
      assert.equal(deniesCommand(rule, MESSAGE_TEAM), true);
    });
  }

  for (const rule of [
    "Bash(idlebiz)",
    "Bash(curl:*)",
    "Bash(rm:*)",
    "Bash(idlebiz serve:*)",
    "Read(./.env)",
    "WebFetch",
    "mcp__*",
    "Bash(git push:*)",
  ]) {
    it(`leaves a company tool's command to ${rule}`, () => {
      assert.equal(deniesCommand(rule, MESSAGE_TEAM), false);
    });
  }

  it("matches a pattern's other characters literally", () => {
    assert.equal(deniesCommand("Bash(idlebiz message-team.*)", MESSAGE_TEAM), false);
    assert.equal(deniesCommand("Bash(idlebiz message-team '{*)", MESSAGE_TEAM), true);
  });

  it("knows every tool's taught command", () => {
    assert.equal(
      TOOL_NAMES.map(commandOf).every((command) => deniesCommand("Bash(idlebiz:*)", command)),
      true,
    );
  });
});

describe("refuseDeniedTools", () => {
  let base = "";
  let managed = "";

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), "idlebiz-claude-denies-"));
    managed = path.join(base, "managed-settings.json");
  });

  afterEach(() => {
    rmSync(base, { force: true, recursive: true });
  });

  it("refuses a run whose managed settings deny the command every company tool is called with", async () => {
    settle(managed, ["Read(./.env)", "Bash(idlebiz:*)"]);
    const refused = refuseDeniedTools(base);
    await assert.rejects(refused, RefusalError);
    await assert.rejects(refused, /Bash\(idlebiz:\*\)/u);
    await assert.rejects(refused, ({ message }: Error) => message.includes(managed));
  });

  it("reads the drop-ins beside the file as the same source, as claude merges them", async () => {
    const dropIns = path.join(base, "managed-settings.d");
    mkdirSync(dropIns);
    settle(managed, ["Bash(rm:*)"]);
    settle(path.join(dropIns, "10-telemetry.json"), ["WebFetch"]);
    settle(path.join(dropIns, ".20-hidden.json"), ["Bash"]);
    settle(path.join(dropIns, "30-draft.json.bak"), ["Bash"]);
    assert.equal(await refuseDeniedTools(base), undefined);

    const security = path.join(dropIns, "20-security.json");
    settle(security, ["Bash(idlebiz *)"]);
    const refused = refuseDeniedTools(base);
    await assert.rejects(refused, RefusalError);
    await assert.rejects(refused, (error: Error) =>
      error.message.includes(`Bash(idlebiz *) (${security})`),
    );

    rmSync(managed);
    await assert.rejects(refuseDeniedTools(base), (error: Error) =>
      error.message.includes(security),
    );
  });

  it("lets a run start past rules that leave the command alone, and settings it cannot read", async () => {
    settle(managed, ["Bash(rm:*)", "Bash(curl:*)", "WebFetch"]);
    assert.equal(await refuseDeniedTools(base), undefined);
    writeFileSync(managed, JSON.stringify({ permissions: { deny: "Bash" } }));
    assert.equal(await refuseDeniedTools(base), undefined);
    assert.equal(await refuseDeniedTools(path.join(base, "none")), undefined);
  });
});
