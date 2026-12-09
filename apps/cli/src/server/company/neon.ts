import { z } from "zod";
import type { NeonKeyStatus } from "@repo/domain/integrations";
import { jsonValueSchema } from "@repo/domain/json";
import { HttpError, fetchOk } from "../lib/http.ts";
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

  try {
    await neon(key, "/projects?limit=1");
  } catch (error) {
    throw new RefusalError(
      error instanceof HttpError && error.refused
        ? "Neon doesn't take this key: create an organization API key and paste it."
        : `${error instanceof HttpError ? neonSays(error) : "Neon could not be reached"} — nothing was saved; try again.`,
      { cause: error },
    );
  }

  await setSecret(NEON_API_KEY, key);
};

export const removeNeonKey = async () => {
  await deleteSecret(NEON_API_KEY);
};

const CreatedSchema = z.object({
  connection_uris: z
    .array(
      z.object({
        connection_parameters: z.object({ pooler_host: z.string().optional() }).optional(),
        connection_uri: z.string(),
      }),
    )
    .min(1),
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
  try {
    const created = CreatedSchema.parse(
      await neon(key, "/projects", {
        body: JSON.stringify({ project: { name } }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      }),
    );

    const [first] = created.connection_uris;

    if (first === undefined) {
      return {
        kind: "failed",
        reason: "Neon answered with no connection URL",
      } satisfies DatabaseResult;
    }

    return {
      kind: "created",
      projectId: created.project.id,
      url: pooled(first.connection_uri, first.connection_parameters?.pooler_host),
    } satisfies DatabaseResult;
  } catch (error) {
    if (error instanceof HttpError && error.refused) {
      return { kind: "refused" } satisfies DatabaseResult;
    }

    return {
      kind: "failed",
      reason: error instanceof HttpError ? neonSays(error) : "Neon could not be reached",
    } satisfies DatabaseResult;
  }
};

export type DatabaseMaker = typeof createDatabase;
