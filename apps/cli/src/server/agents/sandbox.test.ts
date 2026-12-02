import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LoadReport } from "@repo/domain/domain";
import { notingSandbox } from "./sandbox.ts";

describe("notingSandbox", () => {
  const report: LoadReport = {
    skipped: [
      { error: "bad yaml", kind: "task", newerBuild: false, path: "/save/tasks/x/TASK.md" },
    ],
  };

  it("tells the founder beside the save's notes why no run starts", () => {
    assert.deepEqual(notingSandbox(report, "sandbox-exec timed out, so none will start."), {
      skipped: [
        ...report.skipped,
        {
          error: "sandbox-exec timed out, so none will start.",
          kind: "sandbox",
          newerBuild: false,
          path: "/usr/bin/sandbox-exec",
        },
      ],
    });
  });

  it("adds nothing while runs start sandboxed", () => {
    assert.equal(notingSandbox(report, null), report);
  });
});
