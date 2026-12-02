import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Dir } from "@repo/domain/character-frame";
import { lookOf } from "./npc-look.ts";
import type { Activity, Emote, Phase, Situation, Stance } from "./npc-look.ts";

const ACTIVITIES = {
  blocked: { kind: "blocked" },
  idle: { kind: "idle" },
  reading: { kind: "working", pose: "reading" },
  thinking: { kind: "working", pose: "thinking" },
  typing: { kind: "working", pose: "typing" },
} satisfies Record<string, Activity>;

const settled = (activity: Activity, asking: boolean, desk: Dir | null) =>
  ({
    activity,
    asking,
    desk,
    phase: "settled",
    waiting: false,
    walking: false,
  }) satisfies Situation;

const still = (facing: Dir) => ({ facing, kind: "still" }) satisfies Stance;
const typing = (facing: Dir) => ({ facing, kind: "typing" }) satisfies Stance;

describe("lookOf, settled and standing still", () => {
  for (const [activity, asking, desk, emote, stance] of [
    ["idle", false, "up", null, still("down")],
    ["idle", false, null, null, still("down")],
    ["idle", true, "up", "alert", still("down")],
    ["idle", true, null, "alert", still("down")],
    ["typing", false, "up", null, typing("up")],
    ["typing", false, null, null, still("down")],
    ["typing", true, "up", "alert", typing("up")],
    ["typing", true, null, "alert", still("down")],
    ["reading", false, "up", null, still("up")],
    ["reading", false, null, null, still("down")],
    ["reading", true, "up", "alert", still("up")],
    ["reading", true, null, "alert", still("down")],
    ["thinking", false, "up", "think", still("up")],
    ["thinking", false, null, "think", still("down")],
    ["thinking", true, "up", "alert", still("up")],
    ["thinking", true, null, "alert", still("down")],
    ["blocked", false, "up", "alert", still("up")],
    ["blocked", false, null, "alert", still("down")],
    ["blocked", true, "up", "alert", still("up")],
    ["blocked", true, null, "alert", still("down")],
  ] satisfies [keyof typeof ACTIVITIES, boolean, Dir | null, Emote | null, Stance][]) {
    it(`${activity}, asking ${String(asking)}, desk ${String(desk)}`, () => {
      assert.deepEqual(lookOf(settled(ACTIVITIES[activity], asking, desk)), { emote, stance });
    });
  }
});

describe("lookOf, at a desk whose screen is not north of them", () => {
  for (const desk of ["down", "left"] satisfies Dir[]) {
    it(`works and waits facing the screen ${desk}`, () => {
      assert.deepEqual(lookOf(settled(ACTIVITIES.typing, false, desk)).stance, typing(desk));
      assert.deepEqual(lookOf(settled(ACTIVITIES.reading, false, desk)).stance, still(desk));
      assert.deepEqual(lookOf(settled(ACTIVITIES.blocked, false, desk)).stance, still(desk));
    });
  }
});

describe("lookOf, while an ask of theirs waits on the founder", () => {
  for (const [name, activity] of Object.entries(ACTIVITIES)) {
    it(`keeps the "!" over them ${name}`, () => {
      const look = lookOf({ ...settled(activity, false, "up"), waiting: true });
      assert.equal(look.emote, "alert");
    });
  }
});

describe("lookOf, anywhere else", () => {
  it("shows nothing while they wait outside, whatever they were asked or told", () => {
    for (const activity of Object.values(ACTIVITIES)) {
      assert.deepEqual(lookOf({ ...settled(activity, true, "up"), phase: "queued" }), {
        emote: null,
        stance: null,
      });
    }
  });

  for (const phase of ["entering", "leaving"] satisfies Phase[]) {
    const walker = (activity: Activity, asking: boolean) =>
      ({
        ...settled(activity, asking, null),
        phase,
      }) satisfies Situation;

    it(`keeps the emote but leaves the walk alone while ${phase}`, () => {
      assert.deepEqual(lookOf(walker(ACTIVITIES.blocked, false)), { emote: "alert", stance: null });
      assert.deepEqual(lookOf(walker(ACTIVITIES.idle, true)), { emote: "alert", stance: null });
      assert.deepEqual(lookOf(walker(ACTIVITIES.thinking, false)), {
        emote: "think",
        stance: null,
      });
      assert.deepEqual(lookOf(walker(ACTIVITIES.typing, false)), { emote: null, stance: null });
    });
  }

  it("leaves a settled walker's body to the walk, emote and all", () => {
    assert.deepEqual(lookOf({ ...settled(ACTIVITIES.idle, true, null), walking: true }), {
      emote: "alert",
      stance: null,
    });
    assert.deepEqual(lookOf({ ...settled(ACTIVITIES.typing, false, "up"), walking: true }), {
      emote: null,
      stance: null,
    });
  });
});
