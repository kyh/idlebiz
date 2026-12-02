import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { walkGridOf } from "#/renderer/game/office-grid.ts";
import { facingToward, randomFloor, stepToward } from "./movement.ts";

describe("facingToward", () => {
  it("faces along the dominant axis", () => {
    assert.equal(facingToward(5, 1), "right");
    assert.equal(facingToward(-5, 1), "left");
    assert.equal(facingToward(1, -5), "up");
    assert.equal(facingToward(1, 5), "down");
  });

  it("goes sideways on a diagonal, so held WASD keeps the same rule", () => {
    assert.equal(facingToward(3, 3), "right");
    assert.equal(facingToward(-3, -3), "left");
  });

  it("faces the room when there is nowhere to go", () => {
    assert.equal(facingToward(0, 0), "down");
  });
});

describe("stepToward", () => {
  const from = { x: 10, y: 10 };

  it("arrives when the waypoint is within reach", () => {
    assert.deepEqual(stepToward(from, { x: 13, y: 14 }, 5), { kind: "arrive" });
    assert.deepEqual(stepToward(from, from, 0), { kind: "arrive" });
  });

  it("closes exactly `reach` px along the line to the waypoint, facing it", () => {
    const step = stepToward(from, { x: 40, y: 50 }, 5);
    assert.equal(step.kind, "advance");

    if (step.kind !== "advance") {
      return;
    }

    assert.ok(Math.abs(Math.hypot(step.dx, step.dy) - 5) < 0.005);
    assert.ok(Math.abs(step.dx / step.dy - 30 / 40) < 0.005);
    assert.equal(step.facing, "down");
  });

  it("faces the way it is going", () => {
    const step = stepToward(from, { x: -100, y: 12 }, 1);
    assert.equal(step.kind === "advance" && step.facing, "left");
  });
});

describe("randomFloor", () => {
  const grid = walkGridOf({
    cell: 16,
    collision: ["1111111111", "1000011001", "1000011001", "1000000001", "1000011001", "1111111111"],
    cols: 10,
    height: 96,
    rows: 6,
    seats: [],
    spawn: { x: 24, y: 24 },
    width: 160,
  });

  const at = { x: 24, y: 24 };

  it("returns a node centre the body can stand on", () => {
    const spot = randomFloor(grid, at, 48, () => 0.5);
    assert.deepEqual(spot, { x: 24, y: 24 });
  });

  it("keeps sampling until a walkable node turns up", () => {
    const draws = [0, 0.5, 0, 0.5, 0.5, 0.5];
    let i = 0;

    const spot = randomFloor(grid, at, 48, () => {
      const draw = draws[i] ?? 0.5;
      i += 1;

      return draw;
    });

    assert.deepEqual(spot, { x: 24, y: 24 });
    assert.equal(i, 6);
  });

  it("gives up rather than return a wall", () => {
    assert.equal(
      randomFloor(grid, at, 48, () => 0),
      null,
    );
  });
});
