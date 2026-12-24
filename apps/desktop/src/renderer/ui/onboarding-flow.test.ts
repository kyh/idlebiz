import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HireProposal } from "@repo/domain/hire";
import {
  CAPS,
  LOOKS,
  START,
  castingAsk,
  failureOf,
  foundingAsk,
  nextFounding,
  sceneOf,
} from "./onboarding-flow.ts";
import type { Flow, Founding, FoundingEvent } from "./onboarding-flow.ts";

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

type Next = Extract<FoundingEvent, { kind: "next" }>;

const forward = (auth: Next["auth"] = "signed-in"): Next => ({ auth, kind: "next" });

const named: Founding = {
  draft: { ...START.draft, companyName: "Acme AI", founderName: "Ada" },
  flow: START.flow,
};

const replay = (events: FoundingEvent[], from = named) => {
  let founding = from;

  for (const e of events) {
    founding = nextFounding(founding, e);
  }

  return founding;
};

const at = (flow: Flow): Founding => ({ ...named, flow });

const nextFlow = (flow: Flow, e: FoundingEvent) => nextFounding(at(flow), e).flow;

const castFlow: Flow = { step: "team", team: { hires, kind: "cast" } };
const failedFlow: Flow = { step: "team", team: { kind: "failed", message: "no recruiter" } };

describe("the founding flow", () => {
  it("walks a signed-in founder from the title to the founding", () => {
    const { flow } = replay([
      forward(),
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

    assert.deepEqual(flow, { hires, step: "finalize" });
  });

  it("waits on the intro while the CLI is still being checked", () => {
    const intro = replay([forward()]).flow;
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
    const blank = replay([{ edit: { companyName: "", founderName: "  " }, kind: "edited" }]);
    const founder = { ...blank, flow: { step: "founder" } } satisfies Founding;
    assert.equal(nextFounding(founder, forward()), founder);
    const company = { ...blank, flow: { step: "company" } } satisfies Founding;
    assert.equal(nextFounding(company, forward()), company);
    const typed = nextFounding(company, { edit: { companyName: "Acme" }, kind: "edited" });
    assert.deepEqual(nextFounding(typed, forward()).flow, { step: "biztype" });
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
    assert.deepEqual(nextFlow({ step: "background" }, { kind: "back" }), { step: "pitch" });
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
    const refused: Flow = nextFlow(
      { hires, step: "finalize" },
      { kind: "found-failed", message: "no" },
    );

    assert.deepEqual(refused, { failure: "no", hires, step: "budget" });
    assert.equal(failureOf(refused), "no");
    assert.equal(failureOf(nextFlow(refused, forward())), null);
  });

  it("starts the cursor over when a search again recasts the team", () => {
    const recast = nextFlow(castFlow, { kind: "recast" });
    assert.notEqual(sceneOf(recast), sceneOf(castFlow));
    assert.equal(sceneOf(nextFlow(recast, { hires, kind: "cast" })), sceneOf(castFlow));
  });

  it("keeps what the founder gave across back and a rewrite", () => {
    const pitched = replay(
      [
        { edit: { biz: "software", pitch: "Invoices for plumbers" }, kind: "edited" },
        { kind: "back" },
      ],
      at({ step: "pitch" }),
    );

    assert.deepEqual(pitched.flow, { step: "biztype" });
    assert.equal(pitched.draft.biz, "software");
    const rewritten = nextFounding({ ...pitched, flow: failedFlow }, { kind: "rewrite" });
    assert.deepEqual(rewritten.flow, { step: "pitch" });
    assert.equal(rewritten.draft.pitch, "Invoices for plumbers");
  });

  it("browses the looks round in both directions", () => {
    const back = replay([{ by: -1, kind: "looked" }]);
    assert.equal(back.draft.look, LOOKS.length - 1);
    assert.equal(nextFounding(back, { by: 1, kind: "looked" }).draft.look, 0);
  });

  it("asks main for what the founder typed, trimmed, and the cap they picked", () => {
    const draft = {
      ...START.draft,
      capIndex: CAPS.indexOf(null),
      companyName: " Acme AI ",
      founderName: " Ada ",
      pitch: "  ",
    };

    assert.deepEqual(castingAsk(draft), {
      businessType: "custom",
      companyName: "Acme AI",
      mission: null,
    });

    const ask = foundingAsk(draft, hires);
    assert.deepEqual(ask.budget, { mode: "infinite" });
    assert.equal(ask.founderName, "Ada");
    assert.equal(ask.background, null);
    assert.equal(
      foundingAsk({ ...draft, background: " Runs a Discord " }, hires).background,
      "Runs a Discord",
    );
    assert.equal(ask.founderSpriteSeed, LOOKS[0]);
    assert.deepEqual(foundingAsk({ ...draft, capIndex: 0 }, hires).budget, {
      capUsd: CAPS[0],
      mode: "capped",
    });
  });
});
