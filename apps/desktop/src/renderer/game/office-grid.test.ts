import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bodyBlockedAt, findPath, nearestFloor, walkGridOf } from "./office-grid.ts";
import type { OfficeLayoutData } from "./office-layout-schema.ts";

const OPEN = ["1111111111", "1000011001", "1000011001", "1000000001", "1000011001", "1111111111"];
const SEALED = ["1111111111", "1000011001", "1000011001", "1000011001", "1000011001", "1111111111"];

const spawn = { x: 24, y: 24 };
const eastSpot = { x: 120, y: 24 };

const office = (collision: readonly string[], extra: Partial<OfficeLayoutData> = {}) =>
  ({
    cell: 16,
    collision: [...collision],
    cols: 10,
    door: spawn,
    height: 96,
    objects: [],
    pois: [],
    rows: 6,
    seats: [],
    spawn,
    width: 160,
    ...extra,
  }) satisfies OfficeLayoutData;

const eastSeat: Partial<OfficeLayoutData> = {
  seats: [{ facing: "down", role: "work", ...eastSpot }],
};

describe("walk grid", () => {
  const grid = walkGridOf(office(OPEN));

  it("blocks a body whose corners touch a solid cell", () => {
    assert.equal(bodyBlockedAt(grid, 24, 24), false);
    assert.equal(bodyBlockedAt(grid, 72, 24), true);
    assert.equal(bodyBlockedAt(grid, -4, 24), true);
  });

  it("snaps a blocked target to the nearest walkable node", () => {
    assert.deepEqual(nearestFloor(grid, 104, 24), { x: 120, y: 24 });
    assert.deepEqual(nearestFloor(grid, 8, 8), { x: 24, y: 24 });
  });

  it("paths through the corridor and ends exactly on a target the body fits at", () => {
    const path = findPath(grid, spawn, eastSpot);
    assert.deepEqual(path?.at(-1), eastSpot);

    for (const p of path ?? []) {
      assert.equal(bodyBlockedAt(grid, p.x, p.y), false, `${p.x},${p.y}`);
    }
  });

  it("ends on the snapped node when the target itself is blocked", () => {
    const path = findPath(grid, spawn, { x: 104, y: 24 });
    assert.deepEqual(path?.at(-1), { x: 120, y: 24 });
  });

  it("walks as close as the wall allows when the room beyond is sealed", () => {
    const path = findPath(walkGridOf(office(SEALED)), spawn, eastSpot);
    assert.deepEqual(path?.at(-1), { x: 56, y: 24 });
  });

  it("makes a seat's chair solid and seals floor no body can probe", () => {
    const seated = walkGridOf(office(OPEN, eastSeat));
    assert.equal(bodyBlockedAt(seated, eastSpot.x, eastSpot.y), true);
    const pocketed = walkGridOf(office(SEALED));
    assert.equal(pocketed.solid[1]?.[7], true);
  });
});
