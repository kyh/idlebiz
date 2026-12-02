import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ASSET_TOKEN } from "./asset-token.ts";

const tokensIn = (text: string) => [...text.matchAll(ASSET_TOKEN)].map(([token]) => token);

describe("a file path in agent text", () => {
  for (const [text, token] of [
    ["see /Users/x/.idlebiz/acme/shared/plan.md for it", "/Users/x/.idlebiz/acme/shared/plan.md"],
    [
      "see /Users/x/.idlebiz/acme/products/next/workspace/index.html for it",
      "/Users/x/.idlebiz/acme/products/next/workspace/index.html",
    ],
    ["see notes.md for it", "notes.md"],
    ["see docs/spec.md for it", "docs/spec.md"],
    ["see src/shared/domain.ts for it", "src/shared/domain.ts"],
    ["see components/workspace/a.tsx for it", "components/workspace/a.tsx"],
  ] as const) {
    it(`links the path in ${JSON.stringify(text)} as ${JSON.stringify(token)}`, () => {
      assert.deepEqual(tokensIn(text), [token]);
    });
  }

  for (const [text, token] of [
    ["Deployed to https://acme.vercel.app, go look", "https://acme.vercel.app"],
    ["Pay here: https://buy.stripe.com/abc123.", "https://buy.stripe.com/abc123"],
    ["**https://acme.vercel.app**", "https://acme.vercel.app"],
    ["is it live (https://acme.vercel.app/pricing?)", "https://acme.vercel.app/pricing"],
    [
      "see /Users/x/.idlebiz/company/products/ledger/workspace/docs/spec.md.",
      "/Users/x/.idlebiz/company/products/ledger/workspace/docs/spec.md",
    ],
  ] as const) {
    it(`leaves the sentence's punctuation off the link in ${JSON.stringify(text)}`, () => {
      assert.deepEqual(tokensIn(text), [token]);
    });
  }

  it("leaves prose that only looks like a file as text", () => {
    assert.deepEqual(tokensIn("built on Node.js"), []);
  });
});
