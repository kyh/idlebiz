import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { foundingTeamPrompt } from "./onboarding.ts";

describe("foundingTeamPrompt", () => {
  it("casts for the founder's pitch when there is one", () => {
    const text = foundingTeamPrompt("Acme", "a cozy farming roguelike", "game-studio");
    assert.ok(text.includes("Pitch: a cozy farming roguelike"));
    assert.ok(text.includes("tailored to THIS pitch"));
    assert.ok(text.includes("Business type: Game studio."));
  });

  it("casts for the business type alone when the founder left the pick to the team", () => {
    const text = foundingTeamPrompt("Acme", null, "software");
    assert.ok(text.includes("Pitch: none. The founder left what to build to the team"));
    assert.ok(text.includes("tailored to THIS business"));
    assert.ok(text.includes("Business type: Software company."));
    assert.ok(!text.includes("null"));
  });
});
