import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planSeats } from "./office-placement.ts";
import type { SeatPlan } from "./office-placement.ts";

const emp = (id: string, deskIndex: number) => ({ deskIndex, id });
const plan = (entries: [string, number | null][]) => new Map(entries) satisfies SeatPlan;
const none: SeatPlan = new Map();

describe("planSeats", () => {
  it("seats everyone at the desk they were hired into when it is free", () => {
    const out = planSeats(3, [emp("a", 0), emp("b", 1), emp("c", 2)], none);
    assert.deepEqual(
      [...out],
      [
        ["a", 0],
        ["b", 1],
        ["c", 2],
      ],
    );
  });

  it("wraps a hire index past the seat count onto the seats that exist", () => {
    assert.equal(planSeats(2, [emp("a", 5)], none).get("a"), 1);
  });

  it("keeps an incumbent in place when a newcomer was hired into their desk", () => {
    const before = plan([["a", 0]]);
    const out = planSeats(2, [emp("b", 0), emp("a", 0)], before);
    assert.equal(out.get("a"), 0);
    assert.equal(out.get("b"), 1);
  });

  it("gives the lowest free seat when the hired desk is taken", () => {
    const out = planSeats(4, [emp("a", 2), emp("b", 2), emp("c", 2)], none);
    assert.equal(out.get("a"), 2);
    assert.equal(out.get("b"), 0);
    assert.equal(out.get("c"), 1);
  });

  it("leaves the overflow standing, then seats them when a desk frees up", () => {
    const roster = [emp("a", 0), emp("b", 1), emp("c", 2)];
    const full = planSeats(2, roster, none);
    assert.equal(full.get("c"), null);

    const after = planSeats(2, [emp("b", 1), emp("c", 2)], full);
    assert.equal(after.get("b"), 1);
    assert.equal(after.get("c"), 0);
  });

  it("forgets a previous seat the layout no longer has", () => {
    const before = plan([["a", 7]]);
    assert.equal(planSeats(2, [emp("a", 1)], before).get("a"), 1);
  });

  it("tolerates a hire index that is not a whole number", () => {
    assert.equal(planSeats(3, [emp("a", 1.7)], none).get("a"), 1);
    assert.equal(planSeats(3, [emp("b", Number.NaN)], none).get("b"), 0);
    assert.equal(planSeats(3, [emp("c", -1)], none).get("c"), 2);
  });

  it("answers null for everyone when there are no work seats at all", () => {
    const out = planSeats(0, [emp("a", 0), emp("b", 3)], none);
    assert.equal(out.get("a"), null);
    assert.equal(out.get("b"), null);
  });

  it("does not seat an employee who left, even if they had a seat", () => {
    const before = plan([["a", 0]]);
    const out = planSeats(2, [emp("b", 0)], before);
    assert.equal(out.has("a"), false);
    assert.equal(out.get("b"), 0);
  });
});
