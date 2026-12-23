import { createHash } from "node:crypto";
import { unreachable } from "@repo/domain/errors";
import type { IntegrationAsk } from "@repo/domain/domain";
import { emailCredential } from "../mail/email.ts";
import { printfulCredential } from "../printful/token.ts";
import * as store from "../store/store.ts";
import { NEON_API_KEY, VERCEL_TOKEN } from "../vault/names.ts";
import { getSecret } from "../vault/vault.ts";
import { stripeCredential, stripeInTestMode } from "./metrics.ts";

const digestOf = (credential: string) =>
  createHash("sha256").update(credential).digest("hex").slice(0, 16);

const digests = (credential: string | null) => (credential === null ? [] : [digestOf(credential)]);

const vercelHeld = (productId: string | null) => {
  const token = getSecret(VERCEL_TOKEN);

  if (token === null) {
    return [];
  }

  const bound = store
    .listProducts()
    .filter((product) => productId === null || product.id === productId)
    .flatMap(({ vercel }) => (vercel === null ? [] : [vercel.projectId]));

  return [digestOf(token), ...bound];
};

/**
 * What IdleBiz holds now that could answer `ask`: each credential as a digest, since a task's file
 * keeps this, and each Vercel project bound. Empty while nothing does, a test-mode Stripe key too.
 */
export const heldFor = ({
  integration,
  productId,
}: Pick<IntegrationAsk, "integration" | "productId">): string[] => {
  switch (integration) {
    case "email": {
      const credential = emailCredential();

      return digests(credential && JSON.stringify([credential.key, credential.from]));
    }

    case "neon": {
      return digests(getSecret(NEON_API_KEY));
    }

    case "printful": {
      return digests(printfulCredential()?.token ?? null);
    }

    case "stripe": {
      return stripeInTestMode() ? [] : digests(stripeCredential());
    }

    case "vercel": {
      return vercelHeld(productId);
    }

    default: {
      return unreachable(integration);
    }
  }
};

/**
 * Whether what `ask` waits on came after it was asked. A key held all along answers nothing: the
 * run asked over it, as when its vendor turned it away, and would only ask again.
 */
export const connectedSince = (ask: IntegrationAsk) =>
  heldFor(ask).some((held) => ask.held?.includes(held) !== true);
