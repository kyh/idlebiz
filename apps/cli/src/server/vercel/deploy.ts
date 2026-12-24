import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, readlink } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import ignore from "ignore";
import { z } from "zod";
import { HttpError } from "../lib/http.ts";
import { vercelCall, vercelRefusalOf, vercelSays } from "./api.ts";
import type { VercelCallOptions, VercelScope } from "./api.ts";
import { MIN_SECRET_LENGTH } from "../vault/vault.ts";
import type { HeldKey } from "../vault/vault.ts";
import type { KeptEnvValue } from "./env.ts";
import type { VercelBinding } from "@repo/domain/domain";
import { errorMessage } from "@repo/domain/errors";
import { DEPLOY_TIMEOUT_MS } from "../tool-specs.ts";

/** A value no deploy may ship: one set_env set on a product, or a key IdleBiz itself holds. */
export type Unshippable = KeptEnvValue | HeldKey;

/**
 * A production deploy of one folder with its product's token, refused while a file holds a value in
 * `unshippable`. Main names the project, so no file in the folder (`.vercel/project.json`, a `name`
 * in vercel.json) picks which is overwritten.
 */
export interface DeployRequest {
  cwd: string;
  token: string;
  binding: VercelBinding;
  unshippable: readonly Unshippable[];
}

/**
 * What the deploy knows of its visitors reaching the count a users bet is judged on, which takes
 * Web Analytics on in the project, a page that loads its script, and a deploy made after both. The
 * script is only looked for in the files, so finding it is no proof that a page loads it.
 */
export type VisitorCount =
  | { kind: "script-found" }
  | { kind: "no-script" }
  | { kind: "off"; reason: string };

/**
 * `alias` is the production domain Vercel pointed at the deploy, if any. A reason is written for the
 * agent, and holds nothing but Vercel's own words and ours.
 */
export type DeployResult =
  | { kind: "deployed"; url: string; alias: string | null; visitors: VisitorCount }
  | { kind: "failed"; reason: string };

export type Deployer = (req: DeployRequest) => Promise<DeployResult>;

const ALWAYS_IGNORED = [
  ".hg",
  ".git",
  ".gitmodules",
  ".svn",
  ".cache",
  ".next",
  ".now",
  ".vercel",
  ".npmignore",
  ".dockerignore",
  ".gitignore",
  ".*.swp",
  ".DS_Store",
  ".wafpicke-*",
  ".lock-wscript",
  ".env.local",
  ".env.*.local",
  ".venv",
  ".yarn/cache",
  ".pnp*",
  "npm-debug.log",
  "config.gypi",
  "node_modules",
  "__pycache__",
  "venv",
  "CVS",
];

// oxlint-disable-next-line no-bitwise -- open(2) takes its flags as one bit set
const READ_IN_PLACE = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

interface Contents {
  kind: "file" | "link";
  data: Buffer;
  mode: number;
}

const contentsOf = async (at: string): Promise<Contents | null> => {
  const stat = await lstat(at);

  if (stat.isSymbolicLink()) {
    return {
      data: await readlink(at, { encoding: "buffer" }),
      kind: "link",
      mode: stat.mode,
    };
  }

  if (!stat.isFile()) {
    return null;
  }

  const handle = await open(at, READ_IN_PLACE);

  try {
    const opened = await handle.stat();

    return opened.isFile()
      ? { data: await handle.readFile(), kind: "file", mode: opened.mode }
      : null;
  } finally {
    await handle.close();
  }
};

const sha1 = (data: Buffer) => createHash("sha1").update(data).digest("hex");

const ignoreRulesOf = async (root: string) => {
  const rules = ignore().add(ALWAYS_IGNORED);

  try {
    const own = await contentsOf(path.join(root, ".vercelignore"));

    return own?.kind === "file"
      ? rules.add(own.data.toString("utf-8").replaceAll(/(?<start>^|\n)\.\//gu, "$<start>"))
      : rules;
  } catch {
    return rules;
  }
};

interface Entry {
  file: string;
  sha: string;
  size: number;
  mode: number;
}

interface Leak {
  kind: "leak";
  file: string;
  held: Unshippable;
}

interface Folder {
  kind: "entries";
  entries: Entry[];
  namesAnalytics: boolean;
}

const NEVER_A_PAGE = /\.(?:json|lock|lockb|md|txt|ya?ml)$/iu;
const ANALYTICS_SCRIPTS = ["@vercel/analytics", "/_vercel/insights/"];

const namesAnalyticsScript = (file: string, data: Buffer) =>
  !NEVER_A_PAGE.test(file) && ANALYTICS_SCRIPTS.some((name) => data.includes(name));

const entriesOf = async (
  root: string,
  unshippable: readonly Unshippable[],
): Promise<Folder | Leak> => {
  const rules = await ignoreRulesOf(root);
  const guarded = unshippable.filter((held) => held.value.length >= MIN_SECRET_LENGTH);
  const entries: Entry[] = [];
  let namesAnalytics = false;

  const visit: (dir: string) => Promise<Leak | null> = async (dir): Promise<Leak | null> => {
    for (const item of await readdir(path.join(root, dir), { withFileTypes: true })) {
      const file = path.posix.join(dir, item.name);

      if (item.isDirectory()) {
        const leak = rules.ignores(`${file}/`) ? null : await visit(file);

        if (leak !== null) {
          return leak;
        }
      } else if (!rules.ignores(file)) {
        const contents = await contentsOf(path.join(root, file));

        if (contents !== null) {
          const { data, mode } = contents;
          const held = guarded.find(({ value }) => data.includes(value));

          if (held !== undefined) {
            return { file, held, kind: "leak" };
          }

          namesAnalytics ||= namesAnalyticsScript(file, data);
          entries.push({ file, mode, sha: sha1(data), size: data.length });
        }
      }
    }

    return null;
  };

  return (
    (await visit("")) ?? {
      entries: entries.toSorted((a, b) => (a.file < b.file ? -1 : 1)),
      kind: "entries",
      namesAnalytics,
    }
  );
};

const leakReason = ({ file, held }: Leak) =>
  held.kind === "env"
    ? `Nothing was deployed: ${file} holds the value set_env set as ${held.name} on ${held.product}, and a deploy would publish it. Take it out of the folder, read it from process.env.${held.name} instead, then deploy again.`
    : `Nothing was deployed: ${file} holds IdleBiz's own ${held.name}, which never leaves IdleBiz and would be published. Take it out of the folder, then deploy again: what needs that key is a tool IdleBiz runs itself, or a key of the product's own, set with set_env.`;

/**
 * Why the folder may not ship, read before the founder is asked to sign off on a deploy
 * that would only be refused; null when it may, or when it cannot be read, which the
 * deploy's own read then reports.
 */
export const unshippableIn = async (cwd: string, unshippable: readonly Unshippable[]) => {
  try {
    const read = await entriesOf(cwd, unshippable);

    return read.kind === "leak" ? leakReason(read) : null;
  } catch {
    return null;
  }
};

const ProgressSchema = z.object({
  alias: z.array(z.string()).optional(),
  aliasAssigned: z.union([z.boolean(), z.number()]).nullish(),
  aliasError: z.object({ message: z.string() }).nullish(),
  errorMessage: z.string().nullish(),
  readyState: z.string(),
  readySubstate: z.string().optional(),
});

const DeploymentSchema = ProgressSchema.extend({
  id: z.string(),
  url: z.string(),
});

type Deployment = z.infer<typeof DeploymentSchema>;

type VercelCall = (
  route: string,
  init?: VercelCallOptions["init"],
  query?: VercelCallOptions["query"],
) => Promise<Response>;

const callerFor = (scope: VercelScope, deadline: AbortSignal) => {
  const call: VercelCall = (route, init, query) =>
    vercelCall(route, scope, { init, query, signal: deadline });

  return call;
};

const upload = async (call: VercelCall, root: string, entry: Entry) => {
  const now = await contentsOf(path.join(root, entry.file));

  if (now === null || sha1(now.data) !== entry.sha) {
    throw new Error(
      `${entry.file} changed while it was being deployed: let the team finish writing, then deploy again.`,
    );
  }

  await call("/v2/files", {
    body: now.data,
    headers: { "Content-Type": "application/octet-stream", "x-vercel-digest": entry.sha },
    method: "POST",
  });
};

const UPLOADS_AT_ONCE = 8;

const eachAtMost = async <T>(
  items: readonly T[],
  width: number,
  work: (item: T) => Promise<void>,
) => {
  let next = 0;

  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;

      if (item !== undefined) {
        await work(item);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
};

const createDeployment = async (
  call: VercelCall,
  root: string,
  entries: readonly Entry[],
  binding: VercelBinding,
) => {
  const create = async () => {
    const res = await call(
      "/v13/deployments",
      {
        body: JSON.stringify({
          files: entries.map(({ file, mode, sha, size }) => ({ file, mode, sha, size })),
          name: binding.projectName,
          project: binding.projectId,
          target: "production",
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      },
      { skipAutoDetectionConfirmation: "1" },
    );

    return DeploymentSchema.parse(await res.json());
  };

  try {
    return await create();
  } catch (error) {
    const said = error instanceof HttpError ? vercelRefusalOf(error) : null;

    if (said?.code !== "missing_files") {
      throw error;
    }

    const bySha = new Map(entries.map((entry) => [entry.sha, entry]));
    const missing = (said.missing ?? []).flatMap((sha) => bySha.get(sha) ?? []);
    await eachAtMost(missing, UPLOADS_AT_ONCE, (entry) => upload(call, root, entry));
  }

  return await create();
};

const pollDelayMs = (elapsed: number) => {
  if (elapsed <= 15_000) {
    return 1000;
  }

  return elapsed <= 60_000 ? 5000 : 15_000;
};

const failureOf = (d: Deployment) => {
  if (d.readyState === "ERROR") {
    const said = d.errorMessage ? `: ${d.errorMessage}` : "";

    return `Vercel's build failed${said}. Run the build in the product's folder to see why, fix it, then deploy again.`;
  }

  if (d.readyState === "CANCELED") {
    return "Vercel canceled the deployment before it went live.";
  }

  if (d.aliasError) {
    return `Vercel built it but could not point production at it: ${d.aliasError.message}`;
  }

  return null;
};

const isLive = (d: Deployment) =>
  d.readyState === "READY" &&
  (Boolean(d.aliasAssigned) || d.readySubstate === "STAGED" || d.readySubstate === "ROLLING");

const deployed = (d: Deployment, visitors: VisitorCount): DeployResult => ({
  alias: d.aliasAssigned && d.alias?.[0] !== undefined ? `https://${d.alias[0]}` : null,
  kind: "deployed",
  url: `https://${d.url}`,
  visitors,
});

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- a caught value has no narrower honest type
const failureReason = (error: unknown, deadline: AbortSignal) => {
  if (deadline.aborted) {
    return `Vercel had not finished after ${DEPLOY_TIMEOUT_MS / 60_000} minutes. IdleBiz stopped waiting, but the deploy may still go live: check the product's URL before deploying again.`;
  }

  if (!(error instanceof HttpError)) {
    return errorMessage(error);
  }

  const why = vercelRefusalOf(error)?.message;

  return `Vercel turned the deploy down (${error.status})${why === undefined ? "" : `: ${why}`}`;
};

type Shipped = { kind: "live"; deployment: Deployment } | Extract<DeployResult, { kind: "failed" }>;

const ship = async (
  call: VercelCall,
  root: string,
  entries: readonly Entry[],
  binding: VercelBinding,
  deadline: AbortSignal,
): Promise<Shipped> => {
  let latest: Deployment | null = null;

  try {
    latest = await createDeployment(call, root, entries, binding);
    const started = Date.now();

    while (!isLive(latest) && failureOf(latest) === null) {
      await sleep(pollDelayMs(Date.now() - started), undefined, { signal: deadline });
      const res = await call(`/v13/deployments/${encodeURIComponent(latest.id)}`);
      latest = { ...latest, ...ProgressSchema.parse(await res.json()) };
    }

    const failed = failureOf(latest);

    return failed === null
      ? { deployment: latest, kind: "live" }
      : { kind: "failed", reason: failed };
  } catch (error) {
    if (deadline.aborted && latest?.readyState === "READY") {
      return { deployment: latest, kind: "live" };
    }

    return { kind: "failed", reason: failureReason(error, deadline) };
  }
};

const ToggledSchema = z.object({ value: z.literal(true) });

const ANALYTICS_TIMEOUT_MS = 15_000;

const countVisitors = async (
  scope: VercelScope,
  deadline: AbortSignal,
  projectId: string,
  namesAnalytics: boolean,
): Promise<VisitorCount> => {
  const own = AbortSignal.any([deadline, AbortSignal.timeout(ANALYTICS_TIMEOUT_MS)]);

  try {
    const res = await callerFor(scope, own)(
      "/web/insights/toggle",
      {
        body: JSON.stringify({ value: true }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      },
      { projectId },
    );

    ToggledSchema.parse(await res.json());

    return { kind: namesAnalytics ? "script-found" : "no-script" };
  } catch (error) {
    const said = error instanceof HttpError ? vercelRefusalOf(error) : null;

    return { kind: "off", reason: said === null ? errorMessage(error) : vercelSays(said) };
  }
};

/**
 * A production deploy through Vercel's API, run here in main so an employee's process
 * never holds the token. Main reads the folder and Vercel builds it on its own machines:
 * nothing in the folder runs here, where the token is, whatever the files say. It turns the
 * project's Web Analytics on first, as Vercel serves the script only from a deploy made after.
 */
export const deployToVercel: Deployer = async ({ binding, cwd, token, unshippable }) => {
  const deadline = AbortSignal.timeout(DEPLOY_TIMEOUT_MS);
  const scope = { teamId: binding.teamId, token };

  try {
    const read = await entriesOf(cwd, unshippable);

    if (read.kind === "leak") {
      return { kind: "failed", reason: leakReason(read) };
    }

    const { entries, namesAnalytics } = read;
    const visitors = await countVisitors(scope, deadline, binding.projectId, namesAnalytics);
    const shipped = await ship(callerFor(scope, deadline), cwd, entries, binding, deadline);

    return shipped.kind === "failed" ? shipped : deployed(shipped.deployment, visitors);
  } catch (error) {
    return { kind: "failed", reason: failureReason(error, deadline) };
  }
};
