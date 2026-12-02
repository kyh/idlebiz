import { existsSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import rawLayout from "#/renderer/game/office-design.json" with { type: "json" };
import { authoredGrid, bodyBlockedAt, findPath } from "#/renderer/game/office-grid.ts";
import { officeLayoutSchema } from "#/renderer/game/office-layout-schema.ts";
import { OFFICE } from "./office-layout.ts";

const layout = officeLayoutSchema.parse(rawLayout);
const publicDir = path.resolve(import.meta.dirname, "../../../public");

describe("the bundled office", () => {
  it("has a collision grid of the size it claims", () => {
    assert.equal(layout.collision.length, layout.rows);

    for (const row of layout.collision) {
      assert.equal(row.length, layout.cols);
    }
  });

  it("draws only art the app ships", () => {
    const missing = [...new Set(layout.objects.map((obj) => obj.path))].filter(
      (file) => !existsSync(path.join(publicDir, file)),
    );

    assert.deepEqual(missing, []);
  });

  it("places the founder where they can step", () => {
    assert.equal(bodyBlockedAt(OFFICE.grid, OFFICE.spawn.x, OFFICE.spawn.y), false);
  });

  it("lets a walker from spawn reach every seat, point of interest and door", () => {
    const grid = authoredGrid(layout);
    const spots = [layout.door, ...layout.seats, ...layout.pois];
    const unreachable = spots.filter((spot) => findPath(grid, layout.spawn, spot) === null);
    assert.deepEqual(unreachable, []);
  });

  it("walks idlers onto the exact spot of every point of interest and the door", () => {
    const missed = [layout.door, ...layout.pois].filter((spot) => {
      const end = findPath(OFFICE.grid, OFFICE.spawn, spot)?.at(-1);

      return end?.x !== spot.x || end.y !== spot.y;
    });

    assert.deepEqual(missed, []);
  });
});
