import { z } from "zod";

/** Who the company is: its offer, audience and voice, kept by the lead and handed to every run. */
export const BRAND_FILE = "brand.md";

/** The company's plan: milestones as a checklist, kept by the lead and shown to the founder. */
export const PLAN_FILE = "plan.md";

/** What the founder brings: who they can already reach, their accounts and what they know. Given at the founding and handed to every run. */
export const FOUNDER_FILE = "founder.md";

/** What the company's closed bets taught it, newest first, kept by the lead and handed to every run. */
export const LESSONS_FILE = "lessons.md";

/** The file of an employee's own memory folder every run of theirs is handed. */
export const MEMORY_FILE = "MEMORY.md";

/** How deep the library's folders go: a file sits at most this many folders down. */
export const LIBRARY_DEPTH = 2;

/** One file of the library as the page and the briefs list it. */
export interface LibraryEntry {
  /** Relative to the library, with `/` between folders. */
  path: string;
  bytes: number;
  updatedAt: number;
}

/** A file's text as the page shows it, cut at what a read takes. */
export interface LibraryFile {
  path: string;
  text: string;
  cut: boolean;
}

/** What the library holds, as the page reads it: its files, and the plan's progress. */
export interface LibraryView {
  entries: LibraryEntry[];
  plan: PlanProgress | null;
}

/** A path inside the library: names of letters, digits, `.`, `_` and `-`, no hidden one, at most two folders down. */
export const LibraryPathSchema = z
  .string()
  .max(200)
  .regex(
    /^(?:[\w-][\w.-]{0,79}\/){0,2}[\w-][\w.-]{0,79}$/u,
    "a library path is up to two folders and a file, each named with letters, digits, '.', '_' or '-', none starting with '.'",
  );

/** A note the founder adds to the library from the page. */
export const LibraryNoteSchema = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(64 * 1024),
  title: z.string().trim().min(1).max(80),
});

export type LibraryNote = z.infer<typeof LibraryNoteSchema>;

/** A founder's note as the library keeps it. */
export const founderNoteText = ({ text, title }: LibraryNote) =>
  `# ${title}\n\n_From the founder._\n\n${text}\n`;

/** How far the plan has come: its checklist's ticked items over all of them. */
export interface PlanProgress {
  done: number;
  total: number;
}

const CHECKBOX = /^\s*[-*+]\s+\[(?<mark>[ xX])\]\s/u;

/** The plan's progress, read off its markdown checklist; null when it has no checklist. */
export const planProgress = (text: string): PlanProgress | null => {
  let done = 0;
  let total = 0;

  for (const line of text.split("\n")) {
    const box = CHECKBOX.exec(line);

    if (box) {
      total += 1;
      done += box.groups?.mark === " " ? 0 : 1;
    }
  }

  return total === 0 ? null : { done, total };
};

/** A file name for a note titled `title`: lowercase words joined by `-`, ending `.md`. */
export const noteFileName = (title: string) => {
  const stem = title
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 60)
    .replace(/-+$/u, "");

  return `${stem || "note"}.md`;
};
