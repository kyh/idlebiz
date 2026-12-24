import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { beforeEach } from "node:test";
import { parseJson } from "@repo/domain/json";
import { z } from "zod";
import { stripeProjectsDir } from "../paths.ts";
import { standInForStripeCli } from "../stripe-projects/cli.ts";
import { createConnections } from "../stripe-projects/connect.ts";

const RefusalSchema = z.object({
  code: z.string(),
  details: z.record(z.string(), z.string()).optional(),
  message: z.string().default(""),
});

const FakeSchema = z.object({
  calls: z.array(z.string()).default([]),
  linked: z.array(z.string()).default([]),
  plans: z.array(z.string()).default([]),
  refusals: z.record(z.string(), z.array(RefusalSchema)).default({}),
  resources: z
    .record(z.string(), z.object({ rotated: z.number(), service: z.string() }))
    .default({}),
});

type Fake = z.infer<typeof FakeSchema>;

const PLANS = new Map([
  ["neon/postgres", "neon/free"],
  ["resend/email", "resend/free"],
  ["vercel/project", "vercel/hobby"],
]);

const keysOf = (name: string, service: string, rotated: number) => {
  const prefix = name.toUpperCase().replaceAll("-", "_");

  switch (service) {
    case "neon/postgres": {
      return {
        [`${prefix}_CONNECTION_STRING`]: `postgresql://owner:se'cret@ep-${name}.eu.aws.neon.tech/neondb?sslmode=require`,
        [`${prefix}_PROJECT_ID`]: "neon-project",
      };
    }

    case "resend/email": {
      return { [`${prefix}_API_KEY`]: `re_${name}_${rotated}` };
    }

    case "stripe/livemode": {
      return {
        [`${prefix}_PUBLISHABLE_KEY`]: "pk_live_shown",
        [`${prefix}_SECRET_KEY`]: `rk_live_${name}${rotated}`,
      };
    }

    default: {
      return {
        [`${prefix}_PROJECT_ID`]: `prj_${name}`,
        [`${prefix}_TEAM_ID`]: "team_1",
        [`${prefix}_TOKEN`]: `${name}-token-${rotated}`,
      };
    }
  }
};

const quoted = (value: string) =>
  value.includes("'") ? `'${value.replaceAll("'", String.raw`'\''`)}'` : value;

const refusedOver = (fake: Fake, call: string) =>
  Object.entries(fake.refusals)
    .find(([start, left]) => call.startsWith(start) && left.length > 0)?.[1]
    .shift();

const added = (fake: Fake, service: string, args: readonly string[]) => {
  if (!service.includes("/") || [...PLANS.values()].includes(service)) {
    fake.plans.push(service);

    return { data: {}, ok: true };
  }

  const plan = PLANS.get(service);

  if (plan !== undefined && !fake.plans.includes(plan)) {
    return { error: { code: "PLAN_REQUIRED", message: `add ${plan} first` }, ok: false };
  }

  const asked = args[args.indexOf("--name") + 1] ?? "";
  const name = asked in fake.resources ? `${asked}-2` : asked;
  fake.resources[name] = { rotated: 0, service };

  return { data: { service: { key: `res_${name}`, name, status: "complete" } }, ok: true };
};

const listed = (fake: Fake) => {
  const resources = Object.entries(fake.resources);

  return {
    account_providers: fake.linked.map((name) => ({ name, status: "complete" })),
    plans: fake.plans,
    providers: [],
    resource_access_configurations: resources.map(([name, { rotated, service }]) => ({
      access_configuration_keys: Object.keys(keysOf(name, service, rotated)),
      resource_id: `res_${name}`,
    })),
    services: resources.map(([name, { service }]) => ({ id: `res_${name}`, name, service })),
  };
};

const taken = (fake: Fake, [verb = "", what = "", ...rest]: readonly string[]) => {
  switch (verb) {
    case "add": {
      return added(fake, what, rest);
    }

    case "link": {
      fake.linked.push(what);

      return { data: {}, ok: true };
    }

    case "rotate": {
      const held = fake.resources[what];

      if (held !== undefined) {
        held.rotated += 1;
      }

      return { data: {}, ok: true };
    }

    case "env": {
      const lines = Object.entries(fake.resources).flatMap(([name, { rotated, service }]) =>
        Object.entries(keysOf(name, service, rotated)).map(
          ([key, value]) => `${key}=${quoted(value)}`,
        ),
      );

      if (what === "--pull") {
        writeFileSync(".env", `# Stripe's\n${lines.join("\n")}\n`);
      }

      return { data: listed(fake), ok: true };
    }

    default: {
      return { data: listed(fake), ok: true };
    }
  }
};

const fileIn = (home: string) => path.join(home, "fake.json");

const readFake = (home: string) =>
  FakeSchema.parse(existsSync(fileIn(home)) ? parseJson(readFileSync(fileIn(home), "utf-8")) : {});

const answer = (args: readonly string[]) => {
  const fake = readFake(homedir());
  const call = args.filter((arg) => arg !== "projects" && arg !== "--json").join(" ");
  fake.calls.push(call);
  const refusal = refusedOver(fake, call);

  if (refusal !== undefined && call.startsWith("link ")) {
    fake.linked.push(call.split(" ")[1] ?? "");
  }

  const said =
    refusal === undefined
      ? taken(
          fake,
          args.filter((arg) => arg !== "projects"),
        )
      : { error: refusal, ok: false };

  writeFileSync(fileIn(homedir()), JSON.stringify(fake));
  process.stdout.write(JSON.stringify(said));
  process.exitCode = said.ok ? 0 : 1;
};

const home = () => path.join(stripeProjectsDir(), "home");

const change = (edit: (fake: Fake) => void) => {
  const fake = readFake(home());
  edit(fake);
  mkdirSync(home(), { recursive: true });
  writeFileSync(fileIn(home()), JSON.stringify(fake));
};

/**
 * Has main run this file wherever it would run Stripe's CLI: a project of its own under the open
 * save, which takes every call but the ones `refuse` lines a refusal up for. A `link` it refuses is
 * one the founder then approves, so the provider reads as linked from there.
 */
export const fakeStripeCli = () => {
  beforeEach(() => {
    standInForStripeCli([process.execPath, "--no-warnings", import.meta.filename]);
  });

  return {
    calls: () => readFake(home()).calls,
    refuse: (call: string, ...refusals: z.input<typeof RefusalSchema>[]) => {
      change((fake) => {
        fake.refusals[call] = z.array(RefusalSchema).parse(refusals);
      });
    },
  };
};

const unheard = () => null;

/** The founder's connections with no page listening and no browser to open. */
export const unheardConnections = () =>
  createConnections({
    askAgainMs: 1,
    changed: unheard,
    connected: unheard,
    open: () => Promise.resolve(),
  });

if (import.meta.main) {
  answer(process.argv.slice(2));
}
