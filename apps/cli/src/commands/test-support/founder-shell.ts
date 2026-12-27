import { defineCommand, runCommand } from "citty";
import { founderCommands } from "../founder.ts";
import type { FounderIo } from "../founder-io.ts";

/**
 * The founder typing `idlebiz …` against the save at `root`: at a terminal, where each prompt is
 * answered with `typed`, or in a shell with none, where `piped` is what stdin holds.
 */
export const founderShell = (
  root: string,
  { piped = "", typed = null }: { piped?: string; typed?: string | null } = {},
) => {
  const lines: string[] = [];

  const io: FounderIo = {
    ask: () => Promise.resolve(typed ?? ""),
    env: { IDLEBIZ_ROOT_DIR: root },
    out: (line) => lines.push(line),
    stdin: () => Promise.resolve(piped),
    terminal: typed !== null,
  };

  const program = defineCommand({ subCommands: founderCommands(io) });

  return {
    lines,
    run: async (...rawArgs: string[]) => {
      await runCommand(program, { rawArgs });
    },
  };
};
