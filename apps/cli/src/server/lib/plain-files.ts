import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import { LIBRARY_DEPTH, LibraryPathSchema } from "@repo/domain/library";
import type { LibraryEntry, LibraryFile } from "@repo/domain/library";

const FILE_MAX_BYTES = 256 * 1024;

/** The most of each file in full a run's task opens with. */
export const BRIEF_FILE_MAX_BYTES = 4 * 1024;

const LISTED_MAX = 200;

/**
 * `dir`, or null when it is missing or not a plain folder where it stands. Runs write these folders
 * and main reads them unsandboxed, so one swapped for a link leads nowhere.
 */
export const plainFolder = (dir: string): string | null => {
  const stats = lstatSync(dir, { throwIfNoEntry: false });

  if (stats === undefined || !stats.isDirectory()) {
    return null;
  }

  return realpathSync(dir) === path.join(realpathSync(path.dirname(dir)), path.basename(dir))
    ? dir
    : null;
};

const realOf = (file: string): string | null => {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
};

const walk = (dir: string, prefix: string, depth: number, into: LibraryEntry[]) => {
  for (const name of readdirSync(dir).toSorted()) {
    if (into.length >= LISTED_MAX) {
      return;
    }

    const rel = prefix === "" ? name : `${prefix}/${name}`;

    if (!LibraryPathSchema.safeParse(rel).success) {
      continue;
    }

    const stats = lstatSync(path.join(dir, name), { throwIfNoEntry: false });

    if (stats?.isDirectory() && depth < LIBRARY_DEPTH) {
      walk(path.join(dir, name), rel, depth + 1, into);
    } else if (stats?.isFile() && stats.nlink === 1) {
      into.push({ bytes: stats.size, path: rel, updatedAt: stats.mtimeMs });
    }
  }
};

/** Every plain file under `dir`, by path: never one behind a link, which could lead outside it. */
export const listPlainFiles = (dir: string): LibraryEntry[] => {
  const root = plainFolder(dir);
  const entries: LibraryEntry[] = [];

  if (root !== null) {
    walk(root, "", 0, entries);
  }

  return entries;
};

/**
 * The text of the file at `rel` under `dir`, up to `maxBytes`, or null when there is none. Only a
 * plain file inside `dir` is read: no link on the way, no hard link to a file the sandbox keeps
 * from runs.
 */
export const readPlainFile = (
  dir: string,
  rel: string,
  maxBytes = FILE_MAX_BYTES,
): LibraryFile | null => {
  const root = plainFolder(dir);

  if (root === null || !LibraryPathSchema.safeParse(rel).success) {
    return null;
  }

  const file = path.join(root, rel);

  if (realOf(file) !== path.join(realpathSync(root), rel)) {
    return null;
  }

  let fd: number;

  try {
    // oxlint-disable-next-line no-bitwise -- open(2) takes its flags as bits, and no string names O_NOFOLLOW
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }

  try {
    const stats = fstatSync(fd);

    if (!stats.isFile() || stats.nlink !== 1) {
      return null;
    }

    const buffer = Buffer.alloc(maxBytes + 1);
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
    const cut = bytesRead > maxBytes;

    const text = new TextDecoder()
      .decode(buffer.subarray(0, Math.min(bytesRead, maxBytes)), { stream: cut })
      .trim();

    return { cut, path: rel, text };
  } finally {
    closeSync(fd);
  }
};
