import { z } from "zod";
import type { NeonKeyStatus } from "@repo/domain/integrations";
import { jsonValueSchema } from "@repo/domain/json";
import { fetchOk } from "../lib/http.ts";
import type { HttpError } from "../lib/http.ts";
import { answering } from "../lib/vendor-call.ts";
import { RefusalError } from "../refusal.ts";
import { NEON_API_KEY } from "../vault/names.ts";
import { deleteSecret, getSecret, setSecret } from "../vault/vault.ts";

const NEON_API = "https://console.neon.tech/api/v2";
const CALL_TIMEOUT_MS = 30_000;
const NEON_KEY = /^[\w-]{20,200}$/u;

const neon = async (key: string, route: string, init: RequestInit = {}) => {
  const res = await fetchOk(`${NEON_API}${route}`, {
    ...init,
    headers: {
      ...Object.fromEntries(new Headers(init.headers)),
      Accept: "application/json",
      Authorization: `Bearer ${key}`,
    },
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });

  return jsonValueSchema.parse(await res.json());
};

const neonSays = (error: HttpError) => {
  const said = z.object({ message: z.string() }).safeParse(error.answer);

  return said.success ? `Neon said: ${said.data.message}` : `Neon answered ${error.status}`;
};

const answeringNeon = <T>(what: string, call: () => Promise<T>) =>
  answering("Neon", what, call, neonSays);

export const neonKeyStatus = () => {
  const key = getSecret(NEON_API_KEY);

  return (
    key ? { last4: key.slice(-4), state: "set" } : { state: "unset" }
  ) satisfies NeonKeyStatus;
};

/** Keep the founder's Neon key once Neon takes it for listing projects. */
export const saveNeonKey = async (key: string) => {
  if (!NEON_KEY.test(key)) {
    throw new RefusalError(
      "That isn't a Neon API key: create an organization API key in the Neon Console (Organization settings, API keys) and paste it whole.",
    );
  }

  const taken = await answeringNeon("key check", () => neon(key, "/projects?limit=1"));

  if (taken.kind !== "ok") {
    throw new RefusalError(
      taken.kind === "refused"
        ? "Neon doesn't take this key: create an organization API key and paste it."
        : `Nothing was saved, try again: ${taken.reason}.`,
    );
  }

  await setSecret(NEON_API_KEY, key);
};

export const removeNeonKey = async () => {
  await deleteSecret(NEON_API_KEY);
};

const ConnectionSchema = z.object({
  connection_parameters: z.object({ pooler_host: z.string().optional() }).optional(),
  connection_uri: z.string(),
});

const CreatedSchema = z.object({
  connection_uris: z.tuple([ConnectionSchema], ConnectionSchema),
  project: z.object({ id: z.string() }),
});

/** A Postgres database made for one product: its Neon project and the pooled URL its server connects with. */
export type DatabaseResult =
  | { kind: "created"; projectId: string; url: string }
  | { kind: "refused" }
  | { kind: "failed"; reason: string };

const pooled = (uri: string, poolerHost: string | undefined) => {
  if (poolerHost === undefined) {
    return uri;
  }

  const url = new URL(uri);
  url.hostname = poolerHost;

  return url.href;
};

/** Make a Neon project named `name` with the founder's key, answering its pooled connection URL. */
export const createDatabase = async (key: string, name: string) => {
  const created = await answeringNeon("project", async () =>
    CreatedSchema.parse(
      await neon(key, "/projects", {
        body: JSON.stringify({ project: { name } }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      }),
    ),
  );

  if (created.kind === "refused") {
    return { kind: "refused" } satisfies DatabaseResult;
  }

  if (created.kind !== "ok") {
    return { kind: "failed", reason: created.reason } satisfies DatabaseResult;
  }

  const { connection_uris: uris, project } = created.value;
  const [{ connection_parameters: parameters, connection_uri: uri }] = uris;

  return {
    kind: "created",
    projectId: project.id,
    url: pooled(uri, parameters?.pooler_host),
  } satisfies DatabaseResult;
};

export type DatabaseMaker = typeof createDatabase;
