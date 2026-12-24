import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { withoutKeychainHelper } from "@repo/sandbox/profile";
import type { Command } from "@repo/sandbox/profile";
import { parseJson } from "@repo/domain/json";
import { z } from "zod";
import { inheritedEnv } from "../../env.ts";
import { SYSTEM_PATH, proxiesOf, unsandboxedEnv } from "../lib/founder-env.ts";
import { killGroup } from "../lib/kill-group.ts";
import { stripeProjectsDir } from "../paths.ts";

const CALL_TIMEOUT_MS = 3 * 60_000;
const INSTALL_TIMEOUT_MS = 10 * 60_000;

const homeDir = () => path.join(stripeProjectsDir(), "home");

/** The folder the company's Stripe project is kept in, where Stripe's CLI writes the keys it hands over. */
export const projectDir = () => path.join(stripeProjectsDir(), "project");

let standIn: Command | null = null;

/** Runs `command` wherever main would run the Stripe CLI it ships: a test's stand-in. */
export const standInForStripeCli = (command: Command) => {
  standIn = command;
};

const shipped = (): Command => {
  const wrapper = createRequire(import.meta.url).resolve("@stripe/cli/package.json");

  return [
    createRequire(wrapper).resolve(`@stripe/cli-${process.platform}-${process.arch}/bin/stripe`),
  ];
};

const commandOf = (args: readonly string[]): Command => {
  const command: Command = [...(standIn ?? shipped()), ...args];

  return process.platform === "darwin" ? withoutKeychainHelper(command) : command;
};

const envOf = () =>
  unsandboxedEnv(inheritedEnv(), {
    HOME: homeDir(),
    PATH: SYSTEM_PATH,
    STRIPE_CLI_TELEMETRY_OPTOUT: "1",
    ...proxiesOf(inheritedEnv()),
  });

const live = new Set<() => void>();
let stopped = false;

/** Kills every call of Stripe's CLI and lets no other start, so none writes into a save a reset deletes. */
export const stopStripeCli = () => {
  stopped = true;

  for (const stop of live) {
    stop();
  }
};

let last: Promise<unknown> = Promise.resolve();

const inTurn = <T>(call: () => Promise<T>) => {
  const mine = last.then(call);
  last = mine.catch(() => null);

  return mine;
};

const spawnCli = async (args: readonly string[], timeoutMs: number, signal?: AbortSignal) => {
  signal?.throwIfAborted();

  if (stopped) {
    throw new Error("IdleBiz is quitting");
  }

  mkdirSync(homeDir(), { mode: 0o700, recursive: true });
  mkdirSync(projectDir(), { mode: 0o700, recursive: true });
  const [bin, ...rest] = commandOf(args);

  const child = spawn(bin, rest, {
    cwd: projectDir(),
    detached: true,
    env: envOf(),
    stdio: ["ignore", "pipe", "pipe"],
  });

  const stop = () => {
    killGroup(child.pid);
  };

  live.add(stop);
  process.once("exit", stop);
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf-8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const deadline = AbortSignal.timeout(timeoutMs);

  try {
    await once(child, "close", {
      signal: signal === undefined ? deadline : AbortSignal.any([signal, deadline]),
    });
  } catch (error) {
    if (!deadline.aborted) {
      throw error;
    }

    throw new Error("Stripe's CLI did not finish in time", { cause: error });
  } finally {
    live.delete(stop);
    process.off("exit", stop);
    stop();
  }

  return { code: child.exitCode, stderr, stdout };
};

const runCli = (args: readonly string[], timeoutMs: number, signal?: AbortSignal) =>
  inTurn(() => spawnCli(args, timeoutMs, signal));

const AnswerSchema = z.discriminatedUnion("ok", [
  z.object({ data: z.json().optional(), ok: z.literal(true) }),
  z.object({
    error: z.object({
      code: z.string().default("UNKNOWN"),
      details: z.json().optional(),
      message: z.string().default(""),
    }),
    ok: z.literal(false),
  }),
]);

/** What `stripe projects … --json` answered: its data, or why not under a code of Stripe's. */
export type CliAnswer = z.infer<typeof AnswerSchema>;

export type CliRefusal = Extract<CliAnswer, { ok: false }>;

const LONG_WORD = /[\w-]{20,}/gu;

const lastWords = (stderr: string) =>
  (stderr.trim().split("\n").at(-1) ?? "").replaceAll(LONG_WORD, "…").slice(0, 200);

/** `stripe projects` with `args`; an answer that is no JSON of Stripe's is one more refusal. */
export const stripeProjects = async (
  args: readonly string[],
  signal?: AbortSignal,
): Promise<CliAnswer> => {
  const { code, stderr, stdout } = await runCli(
    ["projects", ...args, "--json"],
    CALL_TIMEOUT_MS,
    signal,
  );

  try {
    return AnswerSchema.parse(parseJson(stdout));
  } catch {
    return {
      error: {
        code: "UNREADABLE",
        message: `Stripe's CLI answered nothing IdleBiz reads (exit ${String(code)}) ${lastWords(stderr)}`,
      },
      ok: false,
    };
  }
};

/** Puts the newest Projects plugin beside the CLI, which carries none. */
export const installProjectsPlugin = async (signal: AbortSignal) => {
  const { code, stderr } = await runCli(
    ["plugin", "install", "projects"],
    INSTALL_TIMEOUT_MS,
    signal,
  );

  if (code !== 0) {
    throw new Error(`Stripe's CLI could not be set up: ${lastWords(stderr)}`);
  }
};
