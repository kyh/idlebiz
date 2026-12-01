import { describe, expect, it } from "vitest";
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
    expect(bustOverlapRect(seat, image())).toEqual({ x0: 90, x1: 110, y0: 62, y1: 100 });
    expect(bustOverlapRect(seat, image({ width: 20, x: 105 }))).toEqual({
      x0: 105,
      x1: 110,
      y0: 62,
      y1: 100,
    });
    expect(bustOverlapRect(seat, image({ height: 30 }))).toEqual({
      x0: 90,
      x1: 110,
      y0: 62,
      y1: 70,
    });
  });

  it("is null when the bounds do not meet", () => {
    expect(bustOverlapRect(seat, image({ x: 110 }))).toBeNull();
    expect(bustOverlapRect(seat, image({ y: 100 }))).toBeNull();
    expect(bustOverlapRect(seat, image({ width: 50, x: 0 }))).toBeNull();
  });
});

describe("bustOverlaps", () => {
  it("never reads a texture whose bounds miss the bust", () => {
    let reads = 0;
    const miss = image({ x: 200 });
    expect(
      bustOverlaps(seat, miss, () => {
        reads += 1;

        return solid(40, 80);
      }),
    ).toBe(false);
    expect(reads).toBe(0);
  });

  it("treats an unreadable texture as covering", () => {
    expect(bustOverlaps(seat, image(), () => null)).toBe(true);
  });

  it("looks for an opaque pixel inside the overlap, not just anywhere on the canvas", () => {
    expect(bustOverlaps(seat, image(), () => dotMask(40, 80, 15, 30))).toBe(true);
    expect(bustOverlaps(seat, image(), () => dotMask(40, 80, 2, 30))).toBe(false);
    expect(bustOverlaps(seat, image(), () => dotMask(40, 80, 15, 70))).toBe(false);
    expect(bustOverlaps(seat, image(), () => clear(40, 80))).toBe(false);
  });

  it("reads a flipped image through its flipped pixels", () => {
    expect(bustOverlaps(seat, image({ flipX: true }), () => dotMask(40, 80, 2, 30))).toBe(false);
    expect(bustOverlaps(seat, image({ flipX: true }), () => dotMask(40, 80, 25, 30))).toBe(true);
    expect(bustOverlaps(seat, image({ flipY: true }), () => dotMask(40, 80, 15, 70))).toBe(false);
    expect(bustOverlaps(seat, image({ flipY: true }), () => dotMask(40, 80, 15, 30))).toBe(true);
  });
});

describe("seatDepth", () => {
  const base = characterDepth(seat.y);
  const front: SeatSpot = { ...seat, facing: "down" };

  it("sits just above its own floor line when nothing overlaps", () => {
    expect(seatDepth(front, [], () => solid(1, 1))).toBeCloseTo(base + 0.25);
  });

  it("lifts to the topmost overlapping entity-band image, and no further", () => {
    const room = [
      image({ depth: base + 3 }),
      image({ depth: base + 9 }),
      image({ depth: base + 30, x: 200 }),
    ];

    expect(seatDepth(front, room, () => solid(40, 80))).toBeCloseTo(base + 9.25);
  });

  it("ignores what is already below the sitter and everything overhead", () => {
    const room = [image({ depth: base - 1 }), image({ depth: DEPTH.overhead + 1 })];
    expect(seatDepth(front, room, () => solid(40, 80))).toBeCloseTo(base + 0.25);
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
    expect(read).toEqual([base + 2]);
  });

  describe("behind a chair back", () => {
    const behind: SeatSpot = { ...seat, facing: "up" };
    const desk = image({ depth: base - 20 });
    const chair = image({ depth: base + 1.5 });

    it("stays under the chair south of the sitter and over the desk north of them", () => {
      const depth = seatDepth(behind, [desk, chair], () => solid(40, 80));
      expect(depth).toBeGreaterThan(desk.depth);
      expect(depth).toBeLessThan(chair.depth);
    });

    it("y-sorts on the seat, so a walker passing south of the chair still draws over them", () => {
      expect(seatDepth(behind, [desk, chair], () => solid(40, 80))).toBe(base);
      expect(characterDepth(seat.y + 1)).toBeGreaterThan(base);
    });

    it("never reads a texture", () => {
      let reads = 0;
      seatDepth(behind, [chair], () => {
        reads += 1;

        return solid(40, 80);
      });
      expect(reads).toBe(0);
    });
  });

  it("lifts the same room's front-facing sitter over the chair", () => {
    const chair = image({ depth: base + 1.5 });
    expect(seatDepth(front, [chair], () => solid(40, 80))).toBeGreaterThan(chair.depth);
  });
});
