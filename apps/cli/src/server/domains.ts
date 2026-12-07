import { z } from "zod";
import type { VercelBinding } from "@repo/domain/domain";
import { errorMessage } from "@repo/domain/errors";
import { HttpError } from "./lib/http.ts";
import { vercelCall, vercelGetJson, vercelRefusalOf, vercelSays } from "./vercel-api.ts";
import type { VercelScope } from "./vercel-api.ts";

const WRITE_TIMEOUT_MS = 15_000;

/** A domain name as a registrar takes one: lowercase labels, a dot between each, a TLD of letters. */
export const DomainNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+(?:[a-z]{2,63}|xn--[a-z\d-]{1,59})$/u,
    "a domain is a name like acme.dev: letters, digits and hyphens, a dot before its ending",
  );

const PriceSchema = z.union([z.number(), z.string()]).transform(Number);

const PriceAnswerSchema = z.object({
  purchasePrice: PriceSchema,
  renewalPrice: PriceSchema,
  years: z.number(),
});

/** What registering one domain would come to, as Vercel's registrar says. */
export type DomainOffer =
  | { kind: "taken"; domain: string }
  | { kind: "free"; domain: string; priceUsd: number; renewalUsd: number; years: number }
  | { kind: "refused" }
  | { kind: "unreadable"; domain: string; reason: string };

const registrarSays = (error: HttpError) => {
  const words = z.object({ message: z.string() }).safeParse(error.answer);

  return words.success ? words.data.message : `Vercel answered ${error.status}`;
};

/** Whether `domain` is free to register and what it costs, read with the founder's token. */
export const domainOffer = async (scope: VercelScope, domain: string) => {
  const route = `/v1/registrar/domains/${encodeURIComponent(domain)}`;

  try {
    const { available } = z
      .object({ available: z.boolean() })
      .parse(await vercelGetJson(`${route}/availability`, scope));

    if (!available) {
      return { domain, kind: "taken" } satisfies DomainOffer;
    }

    const price = PriceAnswerSchema.parse(await vercelGetJson(`${route}/price`, scope));

    return {
      domain,
      kind: "free",
      priceUsd: price.purchasePrice,
      renewalUsd: price.renewalPrice,
      years: price.years,
    } satisfies DomainOffer;
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      return { kind: "refused" } satisfies DomainOffer;
    }

    return {
      domain,
      kind: "unreadable",
      reason: error instanceof HttpError ? registrarSays(error) : errorMessage(error),
    } satisfies DomainOffer;
  }
};

export type DomainOfferReader = typeof domainOffer;

const VerificationSchema = z.object({
  domain: z.string(),
  type: z.string(),
  value: z.string(),
});

const AttachedSchema = z.object({
  verification: z.array(VerificationSchema).optional(),
  verified: z.boolean(),
});

/** A DNS record Vercel asks for before it serves a domain it cannot yet verify. */
export type DnsRecord = z.infer<typeof VerificationSchema>;

/** What adding a domain to a product's project came to. */
export type AttachResult =
  | { kind: "verified" }
  | { kind: "unverified"; records: DnsRecord[] }
  | { kind: "refused" }
  | { kind: "failed"; reason: string };

/** Add `domain` to the bound project as a production domain, with the founder's token. */
export const attachDomain = async (binding: VercelBinding, token: string, domain: string) => {
  try {
    const res = await vercelCall(
      `/v10/projects/${encodeURIComponent(binding.projectId)}/domains`,
      { teamId: binding.teamId, token },
      {
        init: {
          body: JSON.stringify({ name: domain }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        },
        signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
      },
    );

    const attached = AttachedSchema.parse(await res.json());

    return (
      attached.verified
        ? { kind: "verified" }
        : { kind: "unverified", records: attached.verification ?? [] }
    ) satisfies AttachResult;
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      return { kind: "refused" } satisfies AttachResult;
    }

    if (error instanceof HttpError) {
      const refusal = vercelRefusalOf(error);

      return {
        kind: "failed",
        reason: refusal === null ? `Vercel answered ${error.status}` : vercelSays(refusal),
      } satisfies AttachResult;
    }

    return { kind: "failed", reason: errorMessage(error) } satisfies AttachResult;
  }
};

export type DomainAttacher = typeof attachDomain;
