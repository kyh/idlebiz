import { describe, expect, it } from "vitest";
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
    expect(
      bootOf({ ...known, authed: null, booted: false, saveIssues: [skip("company")] }),
    ).toEqual({ issues: [skip("company")], kind: "unreadable" });
  });

  it("opens the office past a skipped package that is not the company", () => {
    expect(bootOf({ ...known, saveIssues: [skip("task")] })).toEqual({ kind: "office" });
  });

  it("shows nothing until the first refresh lands", () => {
    expect(bootOf({ ...known, booted: false })).toEqual({ kind: "loading" });
  });

  it("says why when the first refresh failed, and not onboarding", () => {
    expect(bootOf({ ...known, bootFailure: "main went away", booted: false })).toEqual({
      kind: "unreachable",
      message: "main went away",
    });
  });

  it("opens past a failure once a refresh lands", () => {
    expect(bootOf({ ...known, bootFailure: "main went away" })).toEqual({ kind: "office" });
  });

  it("onboards without waiting on the CLI probe", () => {
    expect(bootOf({ ...known, authed: null, hasCompany: false })).toEqual({ kind: "onboarding" });
  });

  it("holds the office until the CLI probe answers", () => {
    expect(bootOf({ ...known, authed: null })).toEqual({ kind: "loading" });
  });

  it("gates a company on a signed-in CLI", () => {
    expect(bootOf({ ...known, authed: false })).toEqual({ kind: "signed-out" });
    expect(bootOf(known)).toEqual({ kind: "office" });
  });
});
