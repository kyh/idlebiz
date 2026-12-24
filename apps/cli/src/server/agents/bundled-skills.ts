import { cpSync, rmSync } from "node:fs";
import path from "node:path";
import { packageFile } from "../../paths.ts";
import { writeJsonFile } from "../lib/fs.ts";

/** The skills IdleBiz ships, a folder each: in the .app or the checkout. */
export const bundledSkillsDir = () => packageFile("resources/skills");

const PLUGIN = {
  description: "IdleBiz's own skills, the only ones its employees load",
  name: "idlebiz",
};

/**
 * Lays the skills in `source` out in `dir` as `SessionSetup` says both runners take them, in place
 * of the last layout, so a skill dropped or renamed since is gone. Only `.agents` is replaced: a
 * root the founder picked may hold a `skills` folder of theirs.
 */
export const layOutSkills = (source: string, dir: string) => {
  const agents = path.join(dir, ".agents");
  rmSync(agents, { force: true, recursive: true });
  cpSync(source, path.join(agents, "skills"), { recursive: true });
  writeJsonFile(path.join(agents, ".claude-plugin", "plugin.json"), PLUGIN);
};
