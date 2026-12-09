import { VERCEL_TOKEN } from "../vault/names.ts";
import { getSecret, setSecret } from "../vault/vault.ts";
import * as store from "../store/store.ts";
import { listProjects, validateToken } from "./projects.ts";
import { errorMessage } from "@repo/domain/errors";
import type { z } from "zod";
import type { connectInput, saveTokenInput } from "@repo/contract/vercel-contract";
import type { VercelListing, VercelTokenStatus } from "@repo/domain/integrations";
import { RefusalError } from "../refusal.ts";

/**
 * What a connection gives the asks waiting on Vercel. The first token saved is what every
 * product's deploy lacked, whichever product it came through; after that, a binding or a new
 * token answers only its own product.
 */
export type VercelConnection = { kind: "token" } | { kind: "product"; productId: string };

const saveToken = async (productId: string, token: string | undefined) => {
  if (token === undefined) {
    return { kind: "product", productId } satisfies VercelConnection;
  }

  const first = getSecret(VERCEL_TOKEN) === null;
  await setSecret(VERCEL_TOKEN, token);

  return (first ? { kind: "token" } : { kind: "product", productId }) satisfies VercelConnection;
};

/** The projects `token` can see, or the saved token's when none is given. */
export const listVercelProjects = async (token?: string) => {
  const key = token ?? getSecret(VERCEL_TOKEN);

  if (!key) {
    return { kind: "refused" } satisfies VercelListing;
  }

  try {
    const check = await validateToken(key);

    if (check.kind === "refused") {
      return check;
    }

    return {
      account: check.account,
      kind: "loaded",
      projects: await listProjects(key),
    } satisfies VercelListing;
  } catch (error) {
    return { kind: "unreachable", reason: errorMessage(error) } satisfies VercelListing;
  }
};

export const connectVercel = async (input: z.infer<typeof connectInput>) => {
  const { productId, token, projectId, projectName, teamId } = input;
  store.requireProduct(productId);
  const connection = await saveToken(productId, token);
  store.setProductVercel(productId, { projectId, projectName, teamId: teamId ?? null });

  return connection;
};

/** Save a token with no project picked: the product's first deploy makes one named after it and binds it. */
export const saveVercelToken = async ({ productId, token }: z.infer<typeof saveTokenInput>) => {
  store.requireProduct(productId);

  return await saveToken(productId, token);
};

export const vercelTokenStatus = () => {
  const token = getSecret(VERCEL_TOKEN);

  return (
    token ? { last4: token.slice(-4), state: "set" } : { state: "unset" }
  ) satisfies VercelTokenStatus;
};

/** Keep a token Vercel takes for the whole company: each product's first deploy makes its project. */
export const saveCompanyVercelToken = async (token: string) => {
  const check = await validateToken(token).catch(() => null);

  if (check === null) {
    throw new RefusalError("Vercel could not be reached — nothing was saved; try again.");
  }

  if (check.kind === "refused") {
    throw new RefusalError(
      "Vercel doesn't take this token: create one at vercel.com/account/tokens with Full Account scope and paste it.",
    );
  }

  await setSecret(VERCEL_TOKEN, token);

  return { kind: "token" } satisfies VercelConnection;
};

export const disconnectVercel = (productId: string) => {
  store.setProductVercel(productId, null);
};
