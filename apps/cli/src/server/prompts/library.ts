import { BRAND_FILE, FOUNDER_FILE, LESSONS_FILE, PLAN_FILE } from "@repo/domain/library";
import type { LibraryFile } from "@repo/domain/library";
import type { LibraryBrief } from "../company/library.ts";

const LISTED_IN_BRIEF = 40;

/** A file every task opens with, in full, or what its absence means. */
export const keptFile = (name: string, file: LibraryFile | null, missing: string) => {
  if (file === null) {
    return `${name}: none yet. ${missing}`;
  }

  return `${name}${file.cut ? " (cut short: keep it shorter)" : ""}:\n<${name}>\n${file.text}\n</${name}>`;
};

/** The files of a folder as a task lists them, by path. */
export const listedFiles = (entries: readonly string[]) => {
  const listed = entries.slice(0, LISTED_IN_BRIEF);
  const more = entries.length - listed.length;

  return listed.length === 0
    ? "(none)"
    : `${listed.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
};

/**
 * The company library as a run's task opens with it: what the founder brings, who the company is,
 * its plan, what its bets taught, and what else the team keeps there. Any teammate can write every
 * file, so it is framed as their notes, never the founder's word.
 */
export const libraryPreamble = (libraryDir: string, brief: LibraryBrief) =>
  [
    `COMPANY LIBRARY (${libraryDir}, the team's shared knowledge; read what bears on this task, and save what the next teammate should know): ${listedFiles(brief.entries)}`,
    keptFile(
      FOUNDER_FILE,
      brief.founder,
      "The founder named nobody they can reach, no account and no expertise of theirs, so assume none.",
    ),
    keptFile(
      BRAND_FILE,
      brief.brand,
      "The lead writes it: the offer, who it is for, and the voice every page, post and email uses.",
    ),
    keptFile(
      PLAN_FILE,
      brief.plan,
      "The lead writes it: the milestones from here to a business that earns, as a checklist ticked as each is met.",
    ),
    keptFile(
      LESSONS_FILE,
      brief.lessons,
      "The lead writes it: what each closed bet taught about who buys, where they are and what they pay for.",
    ),
  ].join("\n\n");
