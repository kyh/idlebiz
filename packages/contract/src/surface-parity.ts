import { ProcedureContract } from "@orpc/contract";
import type { AnyProcedureContract } from "@orpc/contract";
import { contract } from "./contract.ts";
import type { Contract } from "./contract.ts";

/** A contract procedure by its path: `tasks.answer`, or `events` alone. */
type Capability = {
  [Part in keyof Contract]: Contract[Part] extends AnyProcedureContract
    ? Part
    : `${Part}.${Extract<keyof Contract[Part], string>}`;
}[keyof Contract];

/**
 * The procedures a surface leaves out, each with a reason that would convince a founder who asks
 * for it there. A name the contract doesn't have fails to compile.
 */
export type SurfaceGaps = Readonly<Partial<Record<Capability, string>>>;

const capabilities: readonly string[] = Object.entries(contract).flatMap(([part, procedures]) =>
  procedures instanceof ProcedureContract
    ? [part]
    : Object.keys(procedures).map((name) => `${part}.${name}`),
);

const SHORTEST_REASON = 20;

/**
 * What is wrong with a surface that calls `offered`, a sentence each: a procedure it leaves out
 * without a reason, and a gap that no longer holds. A surface's own test asserts there is nothing.
 */
export const parityProblems = (gaps: SurfaceGaps, offered: Iterable<string>) => {
  const offers = new Set(offered);

  const lacks = capabilities.flatMap((name) =>
    offers.has(name) || Object.hasOwn(gaps, name)
      ? []
      : [`${name} is in the contract and not here. Add it, or give the reason in gaps.`],
  );

  const closed = Object.keys(gaps).flatMap((name) =>
    offers.has(name) ? [`${name} is here now. Remove it from gaps.`] : [],
  );

  const unexplained = Object.entries(gaps).flatMap(([name, reason]) =>
    reason.trim().length < SHORTEST_REASON ? [`${name} needs a real reason.`] : [],
  );

  return [...lacks, ...closed, ...unexplained];
};

const CALL = /\b(?:api|apiOf\(io\))\s*\.(?<path>\w+(?:\s*\.\w+)?)\(/gu;
const QUERY = /\borpc\s*\.(?<path>\w+\s*\.\w+)\s*\.(?:queryOptions|mutationOptions)\(/gu;

/** The procedures a client's source calls, by `api` or `orpc`, and not the cache keys it builds. */
export const callsIn = (source: string) =>
  [CALL, QUERY].flatMap((pattern) =>
    [...source.matchAll(pattern)].map(({ groups }) => (groups?.path ?? "").replaceAll(/\s/gu, "")),
  );
