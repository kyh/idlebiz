import { createHash } from "node:crypto";
import { unreachable } from "@repo/domain/errors";
import type { IntegrationAsk, IntegrationKind } from "@repo/domain/domain";
import { emailCredential } from "../mail/email.ts";
import { printfulCredential } from "../printful/token.ts";
import { connectedAt } from "../stripe-projects/connected.ts";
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

    case "neon":
    case "vercel": {
      return connectedAt(integration)?.toString() ?? null;
    }

    case "printful": {
      return printfulCredential()?.token ?? null;
    }

    case "stripe": {
      return stripeInTestMode() ? null : stripeCredential();
    }

    case "whop": {
      return whopCredential()?.key ?? null;
    }

    default: {
      return unreachable(integration);
    }
  }
};

/**
 * What IdleBiz holds now that could answer an ask for `integration`: its credential as a digest,
 * since a task's file keeps this. Empty while it holds none, a test-mode Stripe key too.
 * `credential` is the one its vendor turned away, for an ask over that: another may be held by now.
 */
export const heldFor = (
  { integration }: Pick<IntegrationAsk, "integration">,
  credential = credentialOf(integration),
): string[] => (credential === null ? [] : [digestOf(credential)]);

/**
 * Whether what `ask` waits on came after it was asked. A key held all along answers nothing: the
 * run asked over it, as when its vendor turned it away, and would only ask again.
 */
export const connectedSince = (ask: IntegrationAsk) =>
  heldFor(ask).some((held) => ask.held?.includes(held) !== true);
