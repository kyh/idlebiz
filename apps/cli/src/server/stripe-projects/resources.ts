import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { errorMessage } from "@repo/domain/errors";
import { z } from "zod";
import { projectDir, stripeProjects } from "./cli.ts";
import type { CliRefusal } from "./cli.ts";

const FREE_PLANS = {
  "neon/postgres": "neon/free",
  "resend/email": "resend/free",
  "stripe/livemode": null,
  "vercel/project": "vercel/hobby",
} as const;

/** What IdleBiz makes through Stripe Projects: each on its provider's free plan, never another. */
export type Service = keyof typeof FREE_PLANS;

/** The keys to one resource, by the names Stripe gives them, or why there are none. `signed-out` is only the founder's to fix: they connect again. */
export type Provisioned =
  | { kind: "made"; keys: ReadonlyMap<string, string> }
  | { kind: "signed-out" }
  | { kind: "failed"; reason: string };

const SIGNED_OUT = new Set([
  "BROWSER_AUTH_REQUIRED",
  "PROJECTS_CONTEXT_MISMATCH",
  "PROJECTS_HOST_AUTH_REJECTED",
  "PROJECTS_SESSION_UNUSABLE",
]);

class CliRefusedError extends Error {
  readonly code: string;

  constructor({ error }: CliRefusal) {
    super(error.message === "" ? error.code : error.message);
    this.name = "CliRefusedError";
    this.code = error.code;
  }
}

const asked = async <T>(schema: z.ZodType<T>, args: readonly string[], signal?: AbortSignal) => {
  const answer = await stripeProjects(args, signal);

  if (!answer.ok) {
    throw new CliRefusedError(answer);
  }

  return schema.parse(answer.data);
};

const ProviderSchema = z.object({ name: z.string(), status: z.string() });

const StatusSchema = z.object({
  account_providers: z.array(ProviderSchema).default([]),
  providers: z.array(ProviderSchema).default([]),
  services: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
});

/** Whether the founder's account at `provider` is linked to Stripe now. */
export const isLinked = async (provider: string, signal: AbortSignal) => {
  const status = await asked(StatusSchema, ["status"], signal);

  return [...status.providers, ...status.account_providers].some(
    ({ name, status: at }) => name.toLowerCase() === provider && at === "complete",
  );
};

const resourceNamed = async (name: string): Promise<string | null> => {
  const { services } = await asked(StatusSchema, ["status"]);

  return services.find((held) => held.name === name)?.id ?? null;
};

const EnvSchema = z.object({
  resource_access_configurations: z.array(
    z.object({ access_configuration_keys: z.array(z.string()), resource_id: z.string() }),
  ),
});

const ENV_LINE = /^(?<name>\w+)=(?<value>.*)$/u;

const unquoted = (value: string) =>
  value.length > 1 && value.startsWith("'") && value.endsWith("'")
    ? value.slice(1, -1).replaceAll(String.raw`'\''`, "'")
    : value;

const takePulled = () => {
  const file = path.join(projectDir(), ".env");

  try {
    return readFileSync(file, "utf-8");
  } finally {
    rmSync(file, { force: true });
  }
};

const valuesIn = (env: string) =>
  new Map(
    env.split("\n").flatMap((line) => {
      const { name, value } = ENV_LINE.exec(line)?.groups ?? {};

      return name === undefined || value === undefined ? [] : [[name, unquoted(value)] as const];
    }),
  );

const keysOf = async (id: string): Promise<ReadonlyMap<string, string>> => {
  await asked(z.unknown(), ["env", "--pull", "--yes"]);
  const values = valuesIn(takePulled());
  const listed = await asked(EnvSchema, ["env"]);

  return new Map(
    listed.resource_access_configurations
      .filter((held) => held.resource_id === id)
      .flatMap((held) => held.access_configuration_keys)
      .flatMap((name) => {
        const value = values.get(name);

        return value === undefined ? [] : [[name, value] as const];
      }),
  );
};

/** The key of `keys` whose name ends in `suffix`: Stripe puts the resource's name before it, or not. */
export const keyEnding = (keys: ReadonlyMap<string, string>, suffix: string): string | null =>
  [...keys].find(([name]) => name.endsWith(suffix))?.[1] ?? null;

const AddedSchema = z.object({ service: z.object({ key: z.string() }) });

const accepted = ["--accept-tos", "--yes"];

const add = async (service: Service, name: string, config: Readonly<Record<string, string>>) => {
  const args = [
    "add",
    service,
    "--name",
    name,
    ...(Object.keys(config).length === 0 ? [] : ["--config", JSON.stringify(config)]),
    ...accepted,
  ];

  const plan = FREE_PLANS[service];

  try {
    const { service: made } = await asked(AddedSchema, args);

    return made.key;
  } catch (error) {
    if (plan === null || !(error instanceof CliRefusedError) || error.code !== "PLAN_REQUIRED") {
      throw error;
    }
  }

  await asked(z.unknown(), ["add", plan, ...accepted]);

  const { service: made } = await asked(AddedSchema, args);

  return made.key;
};

const settled = async (keys: () => Promise<ReadonlyMap<string, string>>): Promise<Provisioned> => {
  try {
    return { keys: await keys(), kind: "made" };
  } catch (error) {
    return error instanceof CliRefusedError && SIGNED_OUT.has(error.code)
      ? { kind: "signed-out" }
      : { kind: "failed", reason: errorMessage(error) };
  }
};

/**
 * The keys to the company's `service` named `name`, made with `config` unless it has one: the CLI
 * makes a second under another name when asked again, so a retry after no answer looks first.
 */
export const provision = (
  service: Service,
  name: string,
  config: Readonly<Record<string, string>> = {},
): Promise<Provisioned> =>
  settled(async () => {
    const id = (await resourceNamed(name)) ?? (await add(service, name, config));

    return await keysOf(id);
  });

/** The keys to the resource named `name`, as Stripe holds them now; `anew` has its provider replace them first. */
export const keysNamed = (name: string, anew: boolean): Promise<Provisioned> =>
  settled(async () => {
    const id = await resourceNamed(name);

    if (id === null) {
      throw new Error(`the company's Stripe project holds no ${name}`);
    }

    if (anew) {
      await asked(z.unknown(), ["rotate", name, "--yes"]);
    }

    return await keysOf(id);
  });
