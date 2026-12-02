import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatOptions } from "./chat-options.ts";
import type { Employee } from "@repo/domain/domain";

const employee: Employee = {
  createdAt: 0,
  deskIndex: 0,
  id: "priya",
  instructionsDigest: null,
  lastRunMetrics: null,
  lastShip: null,
  name: "Priya",
  persona: "",
  role: "engineer",
  runner: "claude",
  session: null,
  spriteSeed: "s",
  status: "idle",
  title: "Founding Engineer",
};

describe("a dialogue's options", () => {
  it("offers to build on their last ship, quoting what they said of it", () => {
    const lastShip = { summary: "Added dark mode.", taskId: "dark-mode", title: "Dark mode" };
    const [first] = chatOptions({ ...employee, lastShip }, []);
    assert.equal(first?.label, "Build on: Dark mode");
    assert.ok(first?.instruction.includes("Added dark mode."));
  });

  it("offers nothing to build on before a first ship", () => {
    const labels = chatOptions(employee, []).map((o) => o.label);
    assert.equal(
      labels.some((l) => l.startsWith("Build on")),
      false,
    );
  });
});
