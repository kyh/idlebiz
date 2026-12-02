import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  resolveMentions,
  afterFailure,
  entering,
  isRoutineDue,
  leadOf,
  MAX_AGENTS,
  MAX_TASK_ATTEMPTS,
  MaxAgentsSchema,
  missionFromPitch,
} from "./domain.ts";

describe("missionFromPitch", () => {
  it("keeps a pitch, and reads a blank one as none, leaving the pick to the team", () => {
    assert.equal(missionFromPitch("  a to-do app\n"), "a to-do app");
    assert.equal(missionFromPitch(""), null);
    assert.equal(missionFromPitch(" \n "), null);
  });
});

describe("resolveMentions", () => {
  const roster = [
    { id: "sam-okafor", name: "Sam Okafor" },
    { id: "samantha-cruz", name: "Samantha Cruz" },
    { id: "lee", name: "Lee Park" },
  ];

  it("matches a slug, then a whole first name, never a prefix", () => {
    assert.deepEqual(resolveMentions("@sam-okafor ship it", roster), ["sam-okafor"]);
    assert.deepEqual(resolveMentions("@sam, thoughts?", roster), ["sam-okafor"]);
    assert.deepEqual(resolveMentions("@Samantha and @lee", roster), ["samantha-cruz", "lee"]);
    assert.deepEqual(resolveMentions("email me@example.com", roster), []);
  });

  it("reads a first name with an accent whole, and whichever way it is typed", () => {
    const team = [
      ...roster,
      { id: "zoe-park", name: "Zoë Park" },
      { id: "jose", name: "José Ruiz" },
    ];

    assert.deepEqual(resolveMentions("@Zoë can you fix the signup?", team), ["zoe-park"]);
    assert.deepEqual(resolveMentions("@zoe and @Jose\u0301, thoughts?", team), [
      "zoe-park",
      "jose",
    ]);
    assert.deepEqual(resolveMentions("@Zoëy", team), []);
  });
});

describe("afterFailure", () => {
  it("backs off exponentially until the attempts are spent", () => {
    assert.deepEqual(afterFailure(0, 1000), { attempts: 1, kind: "retry", retryAt: 16_000 });
    assert.deepEqual(afterFailure(1, 1000), { attempts: 2, kind: "retry", retryAt: 31_000 });
    assert.deepEqual(afterFailure(MAX_TASK_ATTEMPTS - 1, 0), {
      attempts: MAX_TASK_ATTEMPTS,
      kind: "dead",
    });
  });
});

describe("isRoutineDue", () => {
  const routine = {
    id: "playtest",
    instruction: "play it",
    intervalHours: 24,
    lastRunAt: null,
    name: "Playtest",
    role: null,
  };

  const DAY = 86_400_000;

  it("waits out the first interval from the founding", () => {
    assert.equal(isRoutineDue(routine, 1000, 1000), false);
    assert.equal(isRoutineDue(routine, 1000, 1000 + DAY), true);
  });

  it("counts from the last run once there is one", () => {
    assert.equal(isRoutineDue({ ...routine, lastRunAt: DAY }, 0, DAY + 1), false);
    assert.equal(isRoutineDue({ ...routine, lastRunAt: DAY }, 0, 2 * DAY), true);
  });
});

describe("leadOf", () => {
  it("is the first hire, whatever anyone's title says", () => {
    assert.equal(leadOf([{ id: "ngozi" }, { id: "mirae" }, { id: "desmond" }]), "ngozi");
  });

  it("has nobody to pick from an empty roster", () => {
    assert.equal(leadOf([]), null);
  });
});

describe("entering", () => {
  it("stamps the moment it settled, and nothing else", () => {
    assert.deepEqual(entering({ kind: "running", runId: "r" }, 5), {
      state: { kind: "running", runId: "r" },
    });
    assert.partialDeepStrictEqual(entering({ kind: "done", summary: null }, 7), { completedAt: 7 });
    assert.partialDeepStrictEqual(entering({ kind: "dead", lastError: "x" }, 8), {
      completedAt: 8,
    });
    assert.partialDeepStrictEqual(entering({ kind: "dropped", reason: "x" }, 10), {
      completedAt: 10,
    });
    assert.deepEqual(entering({ kind: "todo" }, 9), { state: { kind: "todo" } });
  });
});

describe("MaxAgentsSchema", () => {
  for (const typed of ["1", "12", String(MAX_AGENTS)]) {
    it(`takes ${JSON.stringify(typed)} from the settings field`, () => {
      assert.equal(MaxAgentsSchema.safeParse(Number(typed)).success, true);
    });
  }

  for (const typed of ["", "0", "2.5", "twelve", String(MAX_AGENTS + 1)]) {
    it(`refuses ${JSON.stringify(typed)}`, () => {
      assert.equal(MaxAgentsSchema.safeParse(Number(typed)).success, false);
    });
  }
});
