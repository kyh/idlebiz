import { BRAND_FILE, FOUNDER_FILE, PLAN_FILE } from "@repo/domain/library";
import type { LibraryBrief } from "../company/library.ts";

const LISTED_IN_BRIEF = 40;

const kept = (name: string, file: LibraryBrief["brand"], missing: string) => {
  if (file === null) {
    return `${name}: none yet. ${missing}`;
  }

  return `${name}${file.cut ? " (cut short: keep it shorter)" : ""}:\n<${name}>\n${file.text}\n</${name}>`;
};

/**
 * The company library as a run's task opens with it: what the founder brings, who the company is,
 * its plan, and what else the team keeps there. Any teammate can write every file, so it is framed as their notes, never the
 * founder's word.
 */
export const libraryPreamble = (libraryDir: string, brief: LibraryBrief) => {
  const listed = brief.entries.slice(0, LISTED_IN_BRIEF);
  const more = brief.entries.length - listed.length;

  const files =
    listed.length === 0 ? "(empty)" : `${listed.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;

  return [
    `COMPANY LIBRARY (${libraryDir}, the team's shared knowledge; read what bears on this task, and save what the next teammate should know): ${files}`,
    kept(
      FOUNDER_FILE,
      brief.founder,
      "The founder named nobody they can reach, no account and no expertise of theirs, so assume none.",
    ),
    kept(
      BRAND_FILE,
      brief.brand,
      "The lead writes it: the offer, who it is for, and the voice every page, post and email uses.",
    ),
    kept(
      PLAN_FILE,
      brief.plan,
      "The lead writes it: the milestones from here to a business that earns, as a checklist ticked as each is met.",
    ),
  ].join("\n\n");
};
