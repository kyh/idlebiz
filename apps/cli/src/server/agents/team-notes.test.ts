import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { TEAM_NOTES_MAX_BYTES, readTeamNotes } from "./team-notes.ts";
import { teamNotesPrompt } from "../prompts/team-notes.ts";

describe("readTeamNotes", () => {
  let box = "";
  let workspace = "";
  const notes = () => path.join(workspace, "AGENTS.md");

  beforeEach(() => {
    box = mkdtempSync(path.join(tmpdir(), "idlebiz-team-notes-"));
    workspace = path.join(box, "workspace");
    mkdirSync(workspace);
  });

  afterEach(() => {
    rmSync(box, { force: true, recursive: true });
  });

  it("reads the workspace's AGENTS.md", async () => {
    writeFileSync(notes(), "\n# Build\n\npnpm build\n\n");
    assert.deepEqual(await readTeamNotes(workspace), { cut: false, text: "# Build\n\npnpm build" });
  });

  it("finds none in a workspace without one, or with an empty one", async () => {
    assert.equal(await readTeamNotes(workspace), null);
    writeFileSync(notes(), " \n");
    assert.equal(await readTeamNotes(workspace), null);
  });

  it("cuts one longer than a run is handed, and says so", async () => {
    writeFileSync(notes(), "a".repeat(TEAM_NOTES_MAX_BYTES + 10));
    assert.deepEqual(await readTeamNotes(workspace), {
      cut: true,
      text: "a".repeat(TEAM_NOTES_MAX_BYTES),
    });
    writeFileSync(notes(), "a".repeat(TEAM_NOTES_MAX_BYTES));
    assert.partialDeepStrictEqual(await readTeamNotes(workspace), { cut: false });
  });

  it("cuts before a character the limit would split, never inside it", async () => {
    writeFileSync(notes(), `${"a".repeat(TEAM_NOTES_MAX_BYTES - 1)}é`);
    assert.deepEqual(await readTeamNotes(workspace), {
      cut: true,
      text: "a".repeat(TEAM_NOTES_MAX_BYTES - 1),
    });
  });

  it("reads AGENTS.override.md in AGENTS.md's place, as codex does", async () => {
    writeFileSync(notes(), "shared");
    writeFileSync(path.join(workspace, "AGENTS.override.md"), "override");
    assert.deepEqual(await readTeamNotes(workspace), { cut: false, text: "override" });
  });

  it("reads through a link to a file beside it, as a CLAUDE.md the notes once lived in", async () => {
    writeFileSync(path.join(workspace, "CLAUDE.md"), "pnpm build");
    symlinkSync("CLAUDE.md", notes());
    assert.deepEqual(await readTeamNotes(workspace), { cut: false, text: "pnpm build" });
  });

  it("never reads through a link a run left in its place to anything but a file beside it, nor a hard link", async () => {
    const sandboxed = path.join(box, "id_ed25519");
    writeFileSync(sandboxed, "PRIVATE KEY");
    symlinkSync(sandboxed, notes());
    assert.equal(await readTeamNotes(workspace), null);
    rmSync(notes());
    mkdirSync(path.join(workspace, "docs"));
    writeFileSync(path.join(workspace, "docs", "notes.md"), "pnpm build");
    symlinkSync("docs/notes.md", notes());
    assert.equal(await readTeamNotes(workspace), null);
    rmSync(notes());
    linkSync(sandboxed, notes());
    assert.equal(await readTeamNotes(workspace), null);
  });

  it("reads nothing from a folder or a FIFO in its place, and never waits on one", async () => {
    mkdirSync(notes());
    assert.equal(await readTeamNotes(workspace), null);
    rmSync(notes(), { recursive: true });
    execFileSync("/usr/bin/mkfifo", [notes()]);
    assert.equal(await readTeamNotes(workspace), null);
  });
});

describe("teamNotesPrompt", () => {
  it("frames the notes as the team's, and says when they were cut", () => {
    const whole = teamNotesPrompt({ cut: false, text: "pnpm build" });
    assert.ok(whole.includes("<team-notes>\npnpm build\n</team-notes>"));
    assert.ok(whole.includes("not the founder"));
    assert.ok(!whole.includes("cut short"));
    assert.ok(teamNotesPrompt({ cut: true, text: "pnpm build" }).includes("cut short"));
  });
});
