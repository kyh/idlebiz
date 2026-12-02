import { RequestError } from "@agentclientprotocol/sdk";
import {
  classOfRequestError,
  classOfText,
  classOfTypedFailure,
  liftsAt,
  rateLimitResetIn,
} from "./rate-limit.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CLAUDE_RATE_LIMIT_LIFTS_AT,
  CLAUDE_RATE_LIMITED_UPDATE,
} from "./claude-rate-limit.fixture.ts";

const now = new Date("2026-09-23T19:00:00Z");
const minutes = (n: number) => now.getTime() + n * 60_000;

describe("classOfRequestError", () => {
  it("reads ACP's sign-in code and claude's refused logins as auth", () => {
    assert.equal(classOfRequestError(RequestError.authRequired()), "auth");

    for (const errorKind of ["authentication_failed", "oauth_org_not_allowed"]) {
      assert.equal(classOfRequestError(RequestError.internalError({ errorKind })), "auth");
    }
  });

  for (const errorKind of ["verification_required", "cloud_credential_error"]) {
    it(`reads claude's ${errorKind} as a refusal of access no sign-in repairs, as its adapter does`, () => {
      assert.equal(classOfRequestError(RequestError.internalError({ errorKind })), "access-denied");
    });
  }

  for (const errorKind of ["rate_limit", "billing_error", "account_on_hold"]) {
    it(`reads claude's ${errorKind} as a usage limit, never a sign-in`, () => {
      assert.equal(classOfRequestError(RequestError.internalError({ errorKind })), "usage-limit");
    });
  }

  it("reads claude's overload as an overload, apart from a usage limit", () => {
    assert.equal(
      classOfRequestError(RequestError.internalError({ errorKind: "overloaded" }, "Overloaded")),
      "overloaded",
    );
  });

  it("reads output past its room as the session's", () => {
    assert.equal(
      classOfRequestError(RequestError.internalError({ errorKind: "max_output_tokens" })),
      "context",
    );
  });

  it("reads the agent's own text where its kind names nothing of the runner", () => {
    const weekly = RequestError.internalError(
      { errorKind: "unknown" },
      "You've hit your weekly limit · resets 3pm (America/Los_Angeles)",
    );

    assert.equal(classOfRequestError(weekly), "usage-limit");
    assert.equal(
      classOfRequestError(RequestError.internalError({ errorKind: "server_error" })),
      "other",
    );
    assert.equal(
      classOfRequestError(RequestError.internalError(undefined, "Session not found")),
      "other",
    );
    assert.equal(
      classOfRequestError(RequestError.internalError({ errorKind: "brand_new" }, "Overloaded")),
      "overloaded",
    );
  });
});

const of = (category: string, actions: string[], text = "x") =>
  classOfTypedFailure({ actions, category, text });

describe("classOfTypedFailure", () => {
  it("reads codex's typed failures by category and actions", () => {
    assert.equal(of("access", ["login"]), "auth");
    assert.equal(of("limit", []), "usage-limit");
    assert.equal(of("limit", ["retry"]), "usage-limit");
    assert.equal(of("limit", ["new_session"]), "context");
    assert.equal(of("service", ["retry"], "Selected model is at capacity."), "overloaded");
    assert.equal(of("service", ["retry"], "Turn failed"), "other");
    assert.equal(of("request", [], "Bad request"), "other");
  });
});

describe("classOfText", () => {
  it("tells an overload from a usage limit", () => {
    assert.equal(classOfText("overloaded_error"), "overloaded");
    assert.equal(classOfText("You've hit your usage limit"), "usage-limit");
    assert.equal(classOfText("Turn failed"), "other");
  });
});

describe("rateLimitResetIn", () => {
  const { _meta } = CLAUDE_RATE_LIMITED_UPDATE.params.update;
  const info = _meta["_claude/rateLimit"];

  it("is when claude's refused limit lifts, its epoch seconds read off the update its adapter sends", () => {
    assert.equal(rateLimitResetIn(_meta), CLAUDE_RATE_LIMIT_LIFTS_AT);
  });

  it("is null once it allows requests, and says nothing of an update naming no reset", () => {
    for (const status of ["allowed", "allowed_warning"]) {
      assert.equal(rateLimitResetIn({ ..._meta, "_claude/rateLimit": { ...info, status } }), null);
    }

    assert.equal(rateLimitResetIn({ "_claude/rateLimit": { status: "rejected" } }), undefined);
    assert.equal(rateLimitResetIn(null), undefined);
    assert.equal(rateLimitResetIn({ other: true }), undefined);
  });
});

describe("liftsAt", () => {
  it("is the reset the provider reported while it is ahead, over what the text names", () => {
    assert.equal(liftsAt("Try again in 2 hours", minutes(45), now), minutes(45));
    assert.equal(liftsAt("Try again in 2 hours", minutes(-5), now), minutes(120));
    assert.equal(liftsAt("Usage limit", minutes(3 * 24 * 60), now), minutes(3 * 24 * 60));
  });

  it("is the time the agent's text names, else none", () => {
    assert.equal(
      liftsAt("You've hit your usage limit. Try again in 2 hours 15 minutes.", null, now),
      minutes(135),
    );
    assert.equal(liftsAt("Usage limit reached", null, now), null);
    assert.equal(liftsAt("Usage limit reached", minutes(-5), now), null);
  });

  it("reads a reset at a wall-clock time in its zone", () => {
    assert.equal(
      liftsAt("You've hit your weekly limit · resets 3pm (America/Los_Angeles)", null, now),
      minutes(180),
    );
  });

  it("reads the reset past an earlier 'in' that names no time", () => {
    assert.equal(
      liftsAt("Please sign in to continue. Usage limit hit; try again in 2 hours.", null, now),
      minutes(120),
    );
  });

  it("counts days", () => {
    assert.equal(liftsAt("Usage limit hit; try again in 3 days.", null, now), minutes(3 * 24 * 60));
    assert.equal(
      liftsAt("Usage limit hit; try again in 1 day 2 hours.", null, now),
      minutes(26 * 60),
    );
    assert.equal(
      liftsAt("You're out of usage credits · try again in 30 hours", null, now),
      minutes(30 * 60),
    );
  });
});
