import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HireProposal } from "@repo/domain/hire";
import { START, failureOf, nextFlow, sceneOf } from "./onboarding-flow.ts";
import type { Flow, FlowEvent } from "./onboarding-flow.ts";

const hires: HireProposal[] = [
  {
    blurb: "Ships the first build",
    name: "Priya",
    persona: "Builds what the pitch needs first.",
    role: "engineer",
    spriteSeed: "priya",
    title: "Engineer",
  },
];

type Next = Extract<FlowEvent, { kind: "next" }>;

const forward = (auth: Next["auth"] = "signed-in") =>
  ({
    auth,
    companyName: "Acme AI",
    founderName: "Ada",
    kind: "next",
  }) satisfies Next;

const replay = (events: FlowEvent[]) => {
  let flow = START;

  for (const e of events) {
    flow = nextFlow(flow, e);
  }

  return flow;
};

const castFlow: Flow = { step: "team", team: { hires, kind: "cast" } };
const failedFlow: Flow = { step: "team", team: { kind: "failed", message: "no recruiter" } };

describe("the founding flow", () => {
  it("walks a signed-in founder from the title to the founding", () => {
    const founding = replay([
      forward(),
      forward(),
      forward(),
      forward(),
      forward(),
      forward(),
      forward(),
      { hires, kind: "cast" },
      forward(),
      forward(),
    ]);

    assert.deepEqual(founding, { hires, step: "finalize" });
  });

  it("waits on the intro while the CLI is still being checked", () => {
    const intro = replay([forward()]);
    assert.equal(nextFlow(intro, forward("checking")), intro);
    assert.deepEqual(nextFlow(intro, forward("signed-out")), { step: "auth" });
    assert.deepEqual(nextFlow(intro, forward("signed-in")), { step: "founder" });
  });

  it("moves the auth step on only once a CLI signs in", () => {
    const auth: Flow = { step: "auth" };
    assert.equal(nextFlow(auth, forward("signed-out")), auth);
    assert.deepEqual(nextFlow(auth, { kind: "signed-in" }), { step: "founder" });
  });

  it("holds a name step until something is typed", () => {
    const founder: Flow = { step: "founder" };
    assert.equal(nextFlow(founder, { ...forward(), founderName: "  " }), founder);
    const company: Flow = { step: "company" };
    assert.equal(nextFlow(company, { ...forward(), companyName: "" }), company);
  });

  it("refuses back on the team, the budget and the founding", () => {
    const steps: Flow[] = [
      { step: "team", team: { kind: "casting" } },
      castFlow,
      failedFlow,
      { failure: null, hires, step: "budget" },
      { hires, step: "finalize" },
    ];

    for (const flow of steps) {
      assert.equal(nextFlow(flow, { kind: "back" }), flow);
    }

    assert.deepEqual(nextFlow({ step: "pitch" }, { kind: "back" }), { step: "biztype" });
  });

  it("clears the team and goes back to the pitch on a rewrite", () => {
    assert.deepEqual(nextFlow(failedFlow, { kind: "rewrite" }), { step: "pitch" });
  });

  it("casts again on a search again, from a cast team or a failed one", () => {
    for (const flow of [castFlow, failedFlow]) {
      assert.deepEqual(nextFlow(flow, { kind: "recast" }), {
        step: "team",
        team: { kind: "casting" },
      });
    }
  });

  it("lands a casting's result only while it is casting", () => {
    const casting: Flow = { step: "team", team: { kind: "casting" } };
    assert.deepEqual(nextFlow(casting, { kind: "cast-failed", message: "busy" }), {
      step: "team",
      team: { kind: "failed", message: "busy" },
    });
    assert.equal(nextFlow(castFlow, { hires: [], kind: "cast" }), castFlow);
  });

  it("founds only with somebody to found it with", () => {
    const empty: Flow = { failure: null, hires: [], step: "budget" };
    assert.equal(nextFlow(empty, forward()), empty);
  });

  it("returns a refused founding to the budget with main's reason", () => {
    const refused = nextFlow({ hires, step: "finalize" }, { kind: "found-failed", message: "no" });
    assert.deepEqual(refused, { failure: "no", hires, step: "budget" });
    assert.equal(failureOf(refused), "no");
    assert.equal(failureOf(nextFlow(refused, forward())), null);
  });

  it("starts the cursor over when a search again recasts the team", () => {
    const recast = nextFlow(castFlow, { kind: "recast" });
    assert.notEqual(sceneOf(recast), sceneOf(castFlow));
    assert.equal(sceneOf(nextFlow(recast, { hires, kind: "cast" })), sceneOf(castFlow));
  });
});
