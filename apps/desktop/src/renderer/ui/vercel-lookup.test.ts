import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BlockedAsk } from "@repo/domain/domain";
import type { VercelListing, VercelProject } from "@repo/domain/integrations";
import { awaitsVercelToken, lookupFor, problemOf } from "./vercel-lookup.ts";
import type { Listing } from "./vercel-lookup.ts";

const project: VercelProject = { id: "prj_1", name: "acme" };
const listed: VercelListing = { account: "kai", kind: "loaded", projects: [project] };

const answered = (data: VercelListing) =>
  ({ data, error: null, isFetching: false }) satisfies Listing;

describe("the Vercel picker's lookup", () => {
  it("shows a fault reading the saved token instead of asking for a paste", () => {
    const lookup = lookupFor({
      data: undefined,
      error: new Error("Failed to fetch"),
      isFetching: false,
    });

    assert.deepEqual(lookup, { message: "Failed to fetch", state: "error" });
    assert.equal(problemOf(lookup), "Failed to fetch");
  });

  it("asks for a paste when the saved token is refused or missing", () => {
    assert.deepEqual(lookupFor(answered({ kind: "refused" })), { state: "idle" });
  });

  it("says a pasted token was rejected", () => {
    const lookup = lookupFor(answered({ kind: "refused" }), "vercel_x");
    assert.match(problemOf(lookup) ?? "", /rejected/u);
  });

  it("is still checking while the listing on screen is being read again", () => {
    assert.deepEqual(lookupFor({ ...answered(listed), isFetching: true }, "vercel_x"), {
      state: "loading",
    });
  });

  it("remembers which token listed the projects", () => {
    assert.deepEqual(lookupFor(answered(listed), "vercel_x"), {
      account: "kai",
      projects: [project],
      state: "loaded",
      token: "vercel_x",
    });
  });
});

const waiting = (ask: BlockedAsk) => ({ state: { ask } });

const vercelFor = (about: string | null) =>
  ({
    integration: "vercel",
    productId: about,
    reason: "Vercel turned IdleBiz's token away while checking Acme's domains",
    type: "integration",
  }) satisfies BlockedAsk;

describe("a product bound to Vercel", () => {
  it("takes a new token while the team waits on Vercel for it, or for no product named", () => {
    assert.equal(awaitsVercelToken("acme", [waiting(vercelFor("acme"))]), true);
    assert.equal(awaitsVercelToken("acme", [waiting(vercelFor(null))]), true);
  });

  it("only shows its binding while nobody waits on Vercel for it", () => {
    assert.equal(awaitsVercelToken("acme", []), false);
    assert.equal(awaitsVercelToken("acme", [waiting(vercelFor("side"))]), false);
    assert.equal(
      awaitsVercelToken("acme", [
        waiting({
          integration: "stripe",
          productId: null,
          reason: "to count revenue",
          type: "integration",
        }),
        waiting({ question: "Ship it?", type: "question" }),
      ]),
      false,
    );
  });
});
