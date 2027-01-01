import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterContractClient } from "@orpc/contract";
import type { Contract } from "@repo/contract/contract";
import { RPC_PREFIX } from "@repo/contract/routes";
import { inheritedEnv } from "../env.ts";
import { readFounderDoor } from "../server/page/founder-door.ts";
import { launchRoot } from "../server/paths.ts";

/** What a founder's command reads and writes: the env naming the save, a terminal if one is there. */
export interface FounderIo {
  env: NodeJS.ProcessEnv;
  /** Whether a person is at a terminal: stdin and stderr both one. */
  terminal: boolean;
  /** Asks the person at the terminal, the answer unshown when `hidden`. */
  ask: (prompt: string, hidden: boolean) => Promise<string>;
  /** Everything piped in. */
  stdin: () => Promise<string>;
  out: (line: string) => void;
}

const muted = () =>
  new Writable({
    write: (_chunk, _encoding, done) => {
      done();
    },
  });

const askAtTerminal = async (prompt: string, hidden: boolean) => {
  process.stderr.write(prompt);

  const lines = createInterface({
    input: process.stdin,
    output: hidden ? muted() : process.stderr,
    terminal: true,
  });

  try {
    return await lines.question("");
  } finally {
    lines.close();

    if (hidden) {
      process.stderr.write("\n");
    }
  }
};

const CONTROL = /[^\P{Cc}\n\t]/gu;

/** `line` as a terminal may be handed it: what an employee wrote moves no cursor and hides nothing. */
export const printable = (line: string) => line.replaceAll(CONTROL, "");

/** The command's own terminal, pipes and env. */
export const PROCESS_IO: FounderIo = {
  ask: askAtTerminal,
  env: inheritedEnv(),
  out: (line) => process.stdout.write(`${printable(line)}\n`),
  stdin: () => text(process.stdin),
  terminal: process.stdin.isTTY && process.stderr.isTTY,
};

/** The page's API, as a founder's command calls it. */
export type Api = RouterContractClient<Contract>;

/** The IdleBiz running on the save `io` names, called with the founder's bearer. */
export const apiOf = (io: FounderIo) => {
  const root = launchRoot(io.env);
  const door = readFounderDoor(root);

  if (door === null) {
    throw new Error(
      `no IdleBiz is running on ${root}: open IdleBiz first (IDLEBIZ_ROOT_DIR names another save)`,
    );
  }

  const api: Api = createORPCClient(
    new RPCLink({
      headers: { authorization: `Bearer ${door.token}` },
      origin: door.origin,
      url: RPC_PREFIX,
    }),
  );

  return api;
};

/** Refuses `step` where no person is at a terminal, saying where in the window it is done instead. */
export const requireTerminal = (io: FounderIo, step: string, instead: string) => {
  if (!io.terminal) {
    throw new Error(
      `${step} needs you at a terminal, and this has none (an agent's shell never does): ${instead}`,
    );
  }
};

/** Has the person at the terminal type `word` to go on with what `consequence` says, or refuses. */
export const confirmTyped = async (
  io: FounderIo,
  { consequence, refused, word }: { consequence: string; refused: string; word: string },
) => {
  const typed = await io.ask(`Type "${word}" to ${consequence}: `, false);

  if (typed.trim() !== word) {
    throw new Error(refused);
  }
};

/** Whether `typed` says on, refusing a word that says neither on nor off. */
export const isOn = (typed: string) => {
  if (typed !== "on" && typed !== "off") {
    throw new Error(`say on or off, not "${typed}"`);
  }

  return typed === "on";
};

/** `typed` as one of `words`, refusing any other by naming them. */
export const oneOf = <T extends string>(words: readonly T[], typed: string) => {
  const word = words.find((w) => w === typed);

  if (word === undefined) {
    throw new Error(`"${typed}" is none of ${words.join(", ")}`);
  }

  return word;
};
