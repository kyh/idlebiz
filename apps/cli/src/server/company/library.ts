import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import {
  BRAND_FILE,
  FOUNDER_FILE,
  LIBRARY_DEPTH,
  LIBRARY_FOLDER,
  LibraryPathSchema,
  PLAN_FILE,
  founderNoteText,
  noteFileName,
  planProgress,
} from "@repo/domain/library";
import type { LibraryEntry, LibraryFile, LibraryNote, LibraryView } from "@repo/domain/library";
import { atomicWrite } from "../lib/fs.ts";
import { libraryDir, sharedDir } from "../paths.ts";
import { RefusalError } from "../refusal.ts";

const FILE_MAX_BYTES = 256 * 1024;

/** The most of each file in full every run is handed. */
export const BRIEF_FILE_MAX_BYTES = 4 * 1024;

const LISTED_MAX = 200;

const libraryRoot = () => {
  const dir = libraryDir();
  const stats = lstatSync(dir, { throwIfNoEntry: false });

  if (stats === undefined || !stats.isDirectory()) {
    return null;
  }

  return realpathSync(dir) === path.join(realpathSync(sharedDir()), LIBRARY_FOLDER) ? dir : null;
};

const realOf = (file: string) => {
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

/** Every plain file of the library, by path: never one behind a link, which could lead outside it. */
export const listLibrary = () => {
  const root = libraryRoot();
  const entries: LibraryEntry[] = [];

  if (root !== null) {
    walk(root, "", 0, entries);
  }

  return entries;
};

/**
 * The text of the library file at `rel`, up to `maxBytes`, or null when there is none. Main reads
 * it unsandboxed and any run writes there, so only a plain file inside the library is read: no
 * link on the way, no hard link to a file the sandbox keeps from runs.
 */
export const readLibraryFile = (rel: string, maxBytes = FILE_MAX_BYTES): LibraryFile | null => {
  const root = libraryRoot();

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

/** The library as the page shows it: its files, and how far the plan has come. */
export const libraryView = (): LibraryView => {
  const plan = readLibraryFile(PLAN_FILE);

  return {
    entries: listLibrary(),
    plan: plan === null ? null : planProgress(plan.text),
  };
};

/** Who the company is, where it is going and what its founder brings, as every run is handed them. */
export const libraryBrief = () => ({
  brand: readLibraryFile(BRAND_FILE, BRIEF_FILE_MAX_BYTES),
  entries: listLibrary().map((e) => e.path),
  founder: readLibraryFile(FOUNDER_FILE, BRIEF_FILE_MAX_BYTES),
  plan: readLibraryFile(PLAN_FILE, BRIEF_FILE_MAX_BYTES),
});

export type LibraryBrief = ReturnType<typeof libraryBrief>;

/** Keep the founder's note in the library under a name its title gives, never over a file there. */
export const addFounderNote = (note: LibraryNote) => {
  mkdirSync(libraryDir(), { recursive: true });
  const root = libraryRoot();

  if (root === null) {
    throw new RefusalError(
      "The library folder isn't a plain folder of the company workspace, so nothing was saved.",
    );
  }

  const name = noteFileName(note.title);
  const stem = name.slice(0, -".md".length);
  let rel = name;

  for (
    let n = 2;
    lstatSync(path.join(root, rel), { throwIfNoEntry: false }) !== undefined;
    n += 1
  ) {
    rel = `${stem}-${n}.md`;
  }

  atomicWrite(path.join(root, rel), founderNoteText(note));

  return rel;
};
