import { rmSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "../lib/fs.ts";

/**
 * Where a running main tells the founder's own commands its page's origin and the bearer that
 * opens it: one file in the save's root, readable by the founder alone, which no run may read.
 */
export const founderDoorIn = (root: string) => path.join(root, "founder-door.json");

const FounderDoorSchema = z.strictObject({
  origin: z.url(),
  pid: z.number().int().positive(),
  token: z.string().min(1),
});

/** What the door file holds. */
export type FounderDoor = z.infer<typeof FounderDoorSchema>;

/** Writes the door file of the main running on `root`, mode 600. */
export const openFounderDoor = (root: string, door: FounderDoor) => {
  writeJsonFile(founderDoorIn(root), door, { mode: 0o600 });
};

/** Takes the door file away, as main stops. */
export const closeFounderDoor = (root: string) => {
  rmSync(founderDoorIn(root), { force: true });
};

/** The door of the main running on `root`; null when none wrote one. */
export const readFounderDoor = (root: string) =>
  readJsonFile(founderDoorIn(root), FounderDoorSchema);
