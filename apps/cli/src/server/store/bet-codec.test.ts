import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { betToDoc, docToBet } from "./bet-codec.ts";
import { parseDoc, serializeDoc } from "./frontmatter.ts";
import type { Bet, BetClaim, BetState } from "@repo/domain/bets";

const LANDING: BetClaim = { landingPath: "/b/launch-post", metric: "users" };

const bet = (state: BetState, claim: BetClaim = LANDING) =>
  ({
    budgetUsd: 5,
    claim,
    createdAt: 1,
    hypothesis: "a launch post brings visitors",
    id: "launch-post",
    productId: "app",
    readAt: 7,
    reading: 12,
    spentUsd: 1.25,
    state,
    target: 50,
    title: "Launch post",
    windowHours: 48,
  }) satisfies Bet;

const written = (b: Bet) => parseDoc(serializeDoc(betToDoc(b)));

describe("bet codec", () => {
  const states: BetState[] = [
    { kind: "open" },
    { kind: "measuring", until: 99 },
    { closedAt: 9, kind: "won", moved: 61 },
    { closedAt: 9, kind: "killed", moved: 4, reason: "users moved 4 of the 50 it needed" },
    { closedAt: 9, kind: "killed", moved: null, reason: "no source ever reported users" },
  ];

  for (const state of states) {
    it(`round-trips a ${state.kind} bet through BET.md`, () => {
      assert.deepEqual(docToBet(written(bet(state))), bet(state));
    });
  }

  it("round-trips a revenue bet, which owns a tag and no path", () => {
    const revenue = bet({ kind: "open" }, { metric: "revenue" });
    assert.deepEqual(docToBet(written(revenue)), revenue);
  });

  it("reads a bet whose reading carries no time as never read", () => {
    const doc = written(bet({ kind: "measuring", until: 99 }));
    delete doc.metadata.readAt;
    assert.equal(docToBet(doc).readAt, null);
  });

  it("refuses a bet on a number it does not know", () => {
    const doc = written(bet({ kind: "open" }));
    doc.metadata.metric = "vibes";
    assert.throws(() => docToBet(doc), /metadata\.metric/u);
  });
});
