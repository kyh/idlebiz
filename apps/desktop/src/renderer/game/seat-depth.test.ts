import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { characterDepth, DEPTH } from "#/renderer/game/office-depth.ts";
import { bustOverlapRect, bustOverlaps, seatDepth } from "./seat-depth.ts";
import type { RoomImage, SeatSpot } from "./seat-depth.ts";
import type { OpaqueMask } from "./opaque-mask.ts";

const seat = { x: 100, y: 100 };

const image = (overrides: Partial<RoomImage> = {}) =>
  ({
    depth: 0,
    flipX: false,
    flipY: false,
    height: 80,
    width: 40,
    x: 80,
    y: 40,
    ...overrides,
  }) satisfies RoomImage;

const dotMask = (w: number, h: number, px: number, py: number) => {
  const opaque = new Uint8Array(w * h);
  opaque[py * w + px] = 1;

  return { h, opaque, w } satisfies OpaqueMask;
};

const clear = (w: number, h: number) =>
  ({ h, opaque: new Uint8Array(w * h), w }) satisfies OpaqueMask;

const solid = (w: number, h: number) =>
  ({
    h,
    opaque: new Uint8Array(w * h).fill(1),
    w,
  }) satisfies OpaqueMask;

describe("bustOverlapRect", () => {
  it("is the bust clipped to the image bounds, in whole pixels", () => {
    assert.deepEqual(bustOverlapRect(seat, image()), { x0: 90, x1: 110, y0: 62, y1: 100 });
    assert.deepEqual(bustOverlapRect(seat, image({ width: 20, x: 105 })), {
      x0: 105,
      x1: 110,
      y0: 62,
      y1: 100,
    });
    assert.deepEqual(bustOverlapRect(seat, image({ height: 30 })), {
      x0: 90,
      x1: 110,
      y0: 62,
      y1: 70,
    });
  });

  it("is null when the bounds do not meet", () => {
    assert.equal(bustOverlapRect(seat, image({ x: 110 })), null);
    assert.equal(bustOverlapRect(seat, image({ y: 100 })), null);
    assert.equal(bustOverlapRect(seat, image({ width: 50, x: 0 })), null);
  });
});

describe("bustOverlaps", () => {
  it("never reads a texture whose bounds miss the bust", () => {
    let reads = 0;
    const miss = image({ x: 200 });
    assert.equal(
      bustOverlaps(seat, miss, () => {
        reads += 1;

        return solid(40, 80);
      }),
      false,
    );
    assert.equal(reads, 0);
  });

  it("treats an unreadable texture as covering", () => {
    assert.equal(
      bustOverlaps(seat, image(), () => null),
      true,
    );
  });

  it("looks for an opaque pixel inside the overlap, not just anywhere on the canvas", () => {
    assert.equal(
      bustOverlaps(seat, image(), () => dotMask(40, 80, 15, 30)),
      true,
    );
    assert.equal(
      bustOverlaps(seat, image(), () => dotMask(40, 80, 2, 30)),
      false,
    );
    assert.equal(
      bustOverlaps(seat, image(), () => dotMask(40, 80, 15, 70)),
      false,
    );
    assert.equal(
      bustOverlaps(seat, image(), () => clear(40, 80)),
      false,
    );
  });

  it("reads a flipped image through its flipped pixels", () => {
    assert.equal(
      bustOverlaps(seat, image({ flipX: true }), () => dotMask(40, 80, 2, 30)),
      false,
    );
    assert.equal(
      bustOverlaps(seat, image({ flipX: true }), () => dotMask(40, 80, 25, 30)),
      true,
    );
    assert.equal(
      bustOverlaps(seat, image({ flipY: true }), () => dotMask(40, 80, 15, 70)),
      false,
    );
    assert.equal(
      bustOverlaps(seat, image({ flipY: true }), () => dotMask(40, 80, 15, 30)),
      true,
    );
  });
});

describe("seatDepth", () => {
  const base = characterDepth(seat.y);
  const front: SeatSpot = { ...seat, facing: "down" };

  it("sits just above its own floor line when nothing overlaps", () => {
    assert.ok(Math.abs(seatDepth(front, [], () => solid(1, 1)) - (base + 0.25)) < 0.005);
  });

  it("lifts to the topmost overlapping entity-band image, and no further", () => {
    const room = [
      image({ depth: base + 3 }),
      image({ depth: base + 9 }),
      image({ depth: base + 30, x: 200 }),
    ];

    assert.ok(Math.abs(seatDepth(front, room, () => solid(40, 80)) - (base + 9.25)) < 0.005);
  });

  it("ignores what is already below the sitter and everything overhead", () => {
    const room = [image({ depth: base - 1 }), image({ depth: DEPTH.overhead + 1 })];
    assert.ok(Math.abs(seatDepth(front, room, () => solid(40, 80)) - (base + 0.25)) < 0.005);
  });

  it("decodes only the textures whose bounds reach the seat", () => {
    const read: number[] = [];

    const room = [
      image({ depth: base + 1, x: 300 }),
      image({ depth: base + 2 }),
      image({ depth: base + 3, y: 200 }),
    ];

    seatDepth(front, room, (img) => {
      read.push(img.depth);

      return solid(40, 80);
    });
    assert.deepEqual(read, [base + 2]);
  });

  describe("behind a chair back", () => {
    const behind: SeatSpot = { ...seat, facing: "up" };
    const desk = image({ depth: base - 20 });
    const chair = image({ depth: base + 1.5 });

    it("stays under the chair south of the sitter and over the desk north of them", () => {
      const depth = seatDepth(behind, [desk, chair], () => solid(40, 80));
      assert.ok(depth > desk.depth);
      assert.ok(depth < chair.depth);
    });

    it("y-sorts on the seat, so a walker passing south of the chair still draws over them", () => {
      assert.equal(
        seatDepth(behind, [desk, chair], () => solid(40, 80)),
        base,
      );
      assert.ok(characterDepth(seat.y + 1) > base);
    });

    it("never reads a texture", () => {
      let reads = 0;
      seatDepth(behind, [chair], () => {
        reads += 1;

        return solid(40, 80);
      });
      assert.equal(reads, 0);
    });
  });

  it("lifts the same room's front-facing sitter over the chair", () => {
    const chair = image({ depth: base + 1.5 });
    assert.ok(seatDepth(front, [chair], () => solid(40, 80)) > chair.depth);
  });
});
