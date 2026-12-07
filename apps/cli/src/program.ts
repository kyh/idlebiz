import { stripVTControlCharacters } from "node:util";
import { defineCommand, renderUsage, runCommand } from "citty";
import type { CommandDef } from "citty";
import { founderCommands, founderExit } from "./commands/founder.ts";
import { serveCommand } from "./commands/serve.ts";
import { TOOL_VERBS, runTool, toolCommands, toolHelp } from "./commands/tools.ts";
import { readCliVersion } from "./paths.ts";

const program: CommandDef = defineCommand({
  meta: {
    description:
      "IdleBiz's server, which the desktop app runs; the founder's commands, which call the IdleBiz running; and the company's tools, which its employees call",
    name: "idlebiz",
    version: readCliVersion(),
  },
  subCommands: { serve: serveCommand, ...founderCommands(), ...toolCommands() },
});

const HELP_FLAGS = new Set(["--help", "-h"]);
const VERSION_FLAGS = new Set(["--version", "-v"]);

const forStream = (text: string, stream: NodeJS.WriteStream) =>
  stream.isTTY ? text : stripVTControlCharacters(text);

const usage = async () =>
  forStream(`${await renderUsage(program)}\n`, process.stdout).replaceAll(/[ \t]+$/gmu, "");

const asksHelp = (argv: readonly string[]) => {
  const end = argv.indexOf("--");

  return (end === -1 ? argv : argv.slice(0, end)).some((word) => HELP_FLAGS.has(word));
};

const verbFor = (word: string) => {
  const kebab = word.replaceAll("_", "-");

  return TOOL_VERBS.has(kebab) ? kebab : word;
};

/**
 * Runs the command `argv` names, answering the exit code: a tool's says how its call ended. Not
 * citty's runMain, which answers every failure with `process.exit(1)`: `serve` keeps the process
 * after its run resolves, and stays up until the shell lets it go. Failures go to stderr alone,
 * since stdout is `serve`'s protocol and a tool's answer.
 */
export const runCli = async (argv: readonly string[]) => {
  const [first, ...rest] = argv;
  const verb = first === undefined ? undefined : verbFor(first);
  const tool = verb === undefined ? undefined : TOOL_VERBS.get(verb);

  if (verb === undefined || HELP_FLAGS.has(verb) || (tool === undefined && asksHelp(argv))) {
    process.stdout.write(await usage());

    return 0;
  }

  if (tool !== undefined && asksHelp(rest)) {
    process.stdout.write(toolHelp(tool));

    return 0;
  }

  if (VERSION_FLAGS.has(verb)) {
    process.stdout.write(`${readCliVersion()}\n`);

    return 0;
  }

  try {
    if (tool !== undefined) {
      return await runTool(tool, rest);
    }

    await runCommand(program, { rawArgs: [verb, ...rest] });

    return founderExit();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(forStream(`idlebiz: ${message}\n`, process.stderr));

    return 1;
  }
};
