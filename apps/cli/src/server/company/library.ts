import { lstatSync, mkdirSync } from "node:fs";
import path from "node:path";
import {
  BRAND_FILE,
  FOUNDER_FILE,
  LESSONS_FILE,
  PLAN_FILE,
  founderNoteText,
  noteFileName,
  planProgress,
} from "@repo/domain/library";
import type { LibraryEntry, LibraryFile, LibraryNote, LibraryView } from "@repo/domain/library";
import { atomicWrite } from "../lib/fs.ts";
import {
  BRIEF_FILE_MAX_BYTES,
  listPlainFiles,
  plainFolder,
  readPlainFile,
} from "../lib/plain-files.ts";
import { libraryDir } from "../paths.ts";
import { RefusalError } from "../refusal.ts";

/** Every plain file of the library, by path. */
export const listLibrary = (): LibraryEntry[] => listPlainFiles(libraryDir());

/** The text of the library file at `rel`, up to `maxBytes`, or null when there is none. */
export const readLibraryFile = (rel: string, maxBytes?: number): LibraryFile | null =>
  readPlainFile(libraryDir(), rel, maxBytes);

/** The library as the page shows it: its files, and how far the plan has come. */
export const libraryView = (): LibraryView => {
  const plan = readLibraryFile(PLAN_FILE);

  return {
    entries: listLibrary(),
    plan: plan === null ? null : planProgress(plan.text),
  };
};

/** Who the company is, where it is going, what it learned and what its founder brings, as every run is handed them. */
export const libraryBrief = () => ({
  brand: readLibraryFile(BRAND_FILE, BRIEF_FILE_MAX_BYTES),
  entries: listLibrary().map((e) => e.path),
  founder: readLibraryFile(FOUNDER_FILE, BRIEF_FILE_MAX_BYTES),
  lessons: readLibraryFile(LESSONS_FILE, BRIEF_FILE_MAX_BYTES),
  plan: readLibraryFile(PLAN_FILE, BRIEF_FILE_MAX_BYTES),
});

export type LibraryBrief = ReturnType<typeof libraryBrief>;

/** Keep the founder's note in the library under a name its title gives, never over a file there. */
export const addFounderNote = (note: LibraryNote) => {
  mkdirSync(libraryDir(), { recursive: true });
  const root = plainFolder(libraryDir());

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
