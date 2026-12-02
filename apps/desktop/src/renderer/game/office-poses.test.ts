import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_WORK_POSE, poseForToolKind } from "./office-poses.ts";

describe("poseForToolKind", () => {
  it("reads for the kinds that only look", () => {
    assert.equal(poseForToolKind("read"), "reading");
    assert.equal(poseForToolKind("search"), "reading");
    assert.equal(poseForToolKind("fetch"), "reading");
  });

  it("types for the kinds that change something or run something", () => {
    for (const kind of ["edit", "delete", "move", "execute", "switch_mode", "other"]) {
      assert.equal(poseForToolKind(kind), "typing", kind);
    }
  });

  it("thinks for think", () => {
    assert.equal(poseForToolKind("think"), "thinking");
  });

  it("falls back to the default when the agent gave no kind", () => {
    assert.equal(poseForToolKind(undefined), DEFAULT_WORK_POSE);
    assert.equal(poseForToolKind(""), DEFAULT_WORK_POSE);
    assert.equal(poseForToolKind("Read src/app.ts"), DEFAULT_WORK_POSE);
  });
});
