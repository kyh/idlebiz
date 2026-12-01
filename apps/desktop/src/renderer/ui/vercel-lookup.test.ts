import { describe, expect, it } from "vitest";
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

    expect(lookup).toEqual({ message: "Failed to fetch", state: "error" });
    expect(problemOf(lookup)).toBe("Failed to fetch");
  });

  it("asks for a paste when the saved token is refused or missing", () => {
    expect(lookupFor(answered({ kind: "refused" }))).toEqual({ state: "idle" });
  });

  it("says a pasted token was rejected", () => {
    const lookup = lookupFor(answered({ kind: "refused" }), "vercel_x");
    expect(problemOf(lookup)).toMatch(/rejected/u);
  });

  it("is still checking while the listing on screen is being read again", () => {
    expect(lookupFor({ ...answered(listed), isFetching: true }, "vercel_x")).toEqual({
      state: "loading",
    });
  });

  it("remembers which token listed the projects", () => {
    expect(lookupFor(answered(listed), "vercel_x")).toEqual({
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
    expect(awaitsVercelToken("acme", [waiting(vercelFor("acme"))])).toBe(true);
    expect(awaitsVercelToken("acme", [waiting(vercelFor(null))])).toBe(true);
  });

  it("only shows its binding while nobody waits on Vercel for it", () => {
    expect(awaitsVercelToken("acme", [])).toBe(false);
    expect(awaitsVercelToken("acme", [waiting(vercelFor("side"))])).toBe(false);
    expect(
      awaitsVercelToken("acme", [
        waiting({
          integration: "stripe",
          productId: null,
          reason: "to count revenue",
          type: "integration",
        }),
        waiting({ question: "Ship it?", type: "question" }),
      ]),
    ).toBe(false);
  });
});
