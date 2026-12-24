import { createHash } from "node:crypto";
import { unreachable } from "@repo/domain/errors";
import type { IntegrationAsk, IntegrationKind } from "@repo/domain/domain";
import { emailCredential } from "../mail/email.ts";
import { printfulCredential } from "../printful/token.ts";
import * as store from "../store/store.ts";
import { NEON_API_KEY, VERCEL_TOKEN } from "../vault/names.ts";
import { getSecret } from "../vault/vault.ts";
import { whopCredential } from "../whop/key.ts";
import { stripeCredential, stripeInTestMode } from "./metrics.ts";

const digestOf = (credential: string) =>
  createHash("sha256").update(credential).digest("hex").slice(0, 16);

const credentialOf = (integration: IntegrationKind): string | null => {
  switch (integration) {
    case "email": {
      const credential = emailCredential();

      return credential && JSON.stringify([credential.key, credential.from]);
    }

    case "neon": {
      return getSecret(NEON_API_KEY);
    }

    case "printful": {
      return printfulCredential()?.token ?? null;
    }

    case "stripe": {
      return stripeInTestMode() ? null : stripeCredential();
    }

    case "vercel": {
      return getSecret(VERCEL_TOKEN);
    }

    case "whop": {
      return whopCredential()?.key ?? null;
    }

    default: {
      return unreachable(integration);
    }
  }
};

const boundProjects = (productId: string | null) =>
  store
    .listProducts()
    .filter((product) => productId === null || product.id === productId)
    .flatMap(({ vercel }) => (vercel === null ? [] : [vercel.projectId]));

/**
 * What IdleBiz holds now that could answer `ask`: its credential as a digest, since a task's file
 * keeps this, and each Vercel project bound. Empty while nothing does, a test-mode Stripe key too.
 * `credential` is the one its vendor turned away, for an ask over that: the vault may hold another.
 */
export const heldFor = (
  { integration, productId }: Pick<IntegrationAsk, "integration" | "productId">,
  credential = credentialOf(integration),
): string[] =>
  credential === null
    ? []
    : [digestOf(credential), ...(integration === "vercel" ? boundProjects(productId) : [])];

/**
 * Whether what `ask` waits on came after it was asked. A key held all along answers nothing: the
 * run asked over it, as when its vendor turned it away, and would only ask again.
 */
export const connectedSince = (ask: IntegrationAsk) =>
  heldFor(ask).some((held) => ask.held?.includes(held) !== true);
