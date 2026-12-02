import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LoadSkip } from "@repo/domain/domain";
import { bootOf } from "./boot.ts";

const known = { authed: true, bootFailure: null, booted: true, hasCompany: true, saveIssues: [] };

const skip = (kind: LoadSkip["kind"]) =>
  ({
    error: "bad yaml",
    kind,
    newerBuild: false,
    path: `/${kind}`,
  }) satisfies LoadSkip;

describe("bootOf", () => {
  it("stops at an unreadable company before anything else", () => {
    assert.deepEqual(
      bootOf({ ...known, authed: null, booted: false, saveIssues: [skip("company")] }),
      { issues: [skip("company")], kind: "unreadable" },
    );
  });

  it("opens the office past a skipped package that is not the company", () => {
    assert.deepEqual(bootOf({ ...known, saveIssues: [skip("task")] }), { kind: "office" });
  });

  it("shows nothing until the first refresh lands", () => {
    assert.deepEqual(bootOf({ ...known, booted: false }), { kind: "loading" });
  });

  it("says why when the first refresh failed, and not onboarding", () => {
    assert.deepEqual(bootOf({ ...known, bootFailure: "main went away", booted: false }), {
      kind: "unreachable",
      message: "main went away",
    });
  });

  it("opens past a failure once a refresh lands", () => {
    assert.deepEqual(bootOf({ ...known, bootFailure: "main went away" }), { kind: "office" });
  });

  it("onboards without waiting on the CLI probe", () => {
    assert.deepEqual(bootOf({ ...known, authed: null, hasCompany: false }), { kind: "onboarding" });
  });

  it("holds the office until the CLI probe answers", () => {
    assert.deepEqual(bootOf({ ...known, authed: null }), { kind: "loading" });
  });

  it("gates a company on a signed-in CLI", () => {
    assert.deepEqual(bootOf({ ...known, authed: false }), { kind: "signed-out" });
    assert.deepEqual(bootOf(known), { kind: "office" });
  });
});
