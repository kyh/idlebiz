import type Phaser from "phaser";
import { idleFrame, risenOriginY, SEAT_CROP } from "#/renderer/game/character-sheet.ts";
import type { CharacterAnims } from "#/renderer/game/character-sheet.ts";
import { stepToward } from "#/renderer/game/movement.ts";
import type { NpcAttachments } from "#/renderer/game/npc-attachments.ts";
import { lookOf } from "#/renderer/game/npc-look.ts";
import type { Activity, Phase } from "#/renderer/game/npc-look.ts";
import type { PixelPoint } from "#/renderer/game/office-layout-schema.ts";
import { characterDepth } from "#/renderer/game/office-depth.ts";
import { findPath, nearestFloor } from "#/renderer/game/office-grid.ts";
import type { WalkGrid } from "#/renderer/game/office-grid.ts";
import { CHAR_ORIGIN_X } from "@repo/domain/character-frame";
import type { Dir } from "@repo/domain/character-frame";

/** A desk seat (px) an employee occupies. Owned by the office scene. */
export interface Seat {
  readonly x: number;
  readonly y: number;
  /** Depth its occupant renders at while seated — above the workstation, or under a chair
   *  back that faces the camera. Computed by seat-depth.ts from the built room. */
  readonly depth: number;
  /** How far up the screen its occupant draws: set only behind a chair back (seat-depth.ts). */
  readonly rise: number;
  /** Which way its occupant faces their screen. */
  readonly facing: Dir;
}

interface WalkPlan {
  path: PixelPoint[];
  onArrive?: (() => void) | undefined;
}

export interface Npc {
  id: string;
  anims: CharacterAnims;
  sprite: Phaser.GameObjects.Sprite;
  attachments: NpcAttachments;
  /** Their workstation, or null when the office has run out of desks. */
  seat: Seat | null;
  phase: Phase;
  activity: Activity;
  /** They asked the founder something this run — "!" until the run settles. */
  asking: boolean;
  /** An ask of theirs still waits on the founder, whatever they do meanwhile. */
  waiting: boolean;
  plan: WalkPlan | null;
  nextWanderAt: number;
  pendingTimer?: Phaser.Time.TimerEvent | undefined;
}

const NPC_SPEED = 64;

const setDepthIfChanged = (sprite: Phaser.GameObjects.Sprite, depth: number) => {
  if (sprite.depth !== depth) {
    sprite.setDepth(depth);
  }
};

const riseIfChanged = (sprite: Phaser.GameObjects.Sprite, rise: number) => {
  const originY = risenOriginY(rise);

  if (sprite.originY !== originY) {
    sprite.setOrigin(CHAR_ORIGIN_X, originY);
  }
};

export const clearPending = (npc: Npc) => {
  npc.pendingTimer?.remove();
  npc.pendingTimer = undefined;
};

export const atSeat = (npc: Npc) => {
  const { seat } = npc;

  return seat !== null && Math.hypot(npc.sprite.x - seat.x, npc.sprite.y - seat.y) < 4;
};

export const standFacing = (npc: Npc, dir: Dir) => {
  npc.sprite.anims.stop();
  npc.sprite.setFrame(idleFrame(dir));
};

/** Put what npc-look decides on the sprite and over their head. */
export const applyLook = (npc: Npc) => {
  const { emote, stance } = lookOf({
    activity: npc.activity,
    asking: npc.asking,
    desk: npc.seat && atSeat(npc) ? npc.seat.facing : null,
    phase: npc.phase,
    waiting: npc.waiting,
    walking: npc.plan !== null,
  });

  npc.attachments.showEmote(emote);

  if (stance?.kind === "typing") {
    npc.sprite.play(npc.anims.walk[stance.facing], true);
  } else if (stance) {
    standFacing(npc, stance.facing);
  }
};

/** The chair is solid, so a walk to it ends beside it; the sitter is placed on it. */
export const sitDown = (npc: Npc) => {
  if (npc.seat) {
    npc.sprite.setPosition(npc.seat.x, npc.seat.y);
  }

  applyLook(npc);
};

/** Set off for `to`, calling `onArrive` there; false when there is no way through. */
export const walkTo = (npc: Npc, grid: WalkGrid, to: PixelPoint, onArrive?: () => void) => {
  const start = nearestFloor(grid, npc.sprite.x, npc.sprite.y);

  if (!start) {
    return false;
  }

  if (Math.hypot(npc.sprite.x - start.x, npc.sprite.y - start.y) > 2) {
    npc.sprite.setPosition(start.x, start.y);
  }

  const path = findPath(grid, npc.sprite, to);

  if (!path || path.length === 0) {
    return false;
  }

  clearPending(npc);
  npc.plan = { onArrive, path };

  return true;
};

/** One frame along the plan; the arrival hook runs once the last waypoint is reached. */
export const stepAlong = (npc: Npc, plan: WalkPlan, dt: number) => {
  const [waypoint] = plan.path;

  if (!waypoint) {
    npc.plan = null;
    applyLook(npc);
    plan.onArrive?.();

    return;
  }

  const step = stepToward(npc.sprite, waypoint, NPC_SPEED * dt);

  if (step.kind === "arrive") {
    npc.sprite.setPosition(waypoint.x, waypoint.y);
    plan.path.shift();

    return;
  }

  npc.sprite.x += step.dx;
  npc.sprite.y += step.dy;
  npc.sprite.play(npc.anims.walk[step.facing], true);
};

/**
 * Seated employees are drawn as a bust lifted above their workstation — the pack paints
 * its seated workers over the chair with the desk in front, which y-sorting alone can't
 * do (a chair's floor contact is south of its occupant, so it would hide them). Behind a
 * chair back they stay under it, risen so their head clears it. Walkers y-sort normally,
 * on their soles.
 */
export const applyDepth = (npc: Npc) => {
  const { seat } = npc;

  if (!npc.plan && npc.phase === "settled" && seat && atSeat(npc)) {
    if (!npc.sprite.isCropped) {
      npc.sprite.setCrop(SEAT_CROP.x, SEAT_CROP.y, SEAT_CROP.w, SEAT_CROP.h);
    }

    riseIfChanged(npc.sprite, seat.rise);
    setDepthIfChanged(npc.sprite, seat.depth);

    return;
  }

  if (npc.sprite.isCropped) {
    npc.sprite.setCrop();
  }

  riseIfChanged(npc.sprite, 0);
  setDepthIfChanged(npc.sprite, characterDepth(npc.sprite.y));
};
