import { z } from "zod";
import type { Budget, Company } from "@repo/domain/domain";
import { BUSINESS_TYPE_IDS } from "@repo/domain/domain";
import { HOLD_RULE_IDS } from "@repo/domain/hold-rules";
import type { HoldRuleId } from "@repo/domain/hold-rules";
import { sharedDir } from "../paths.ts";
import { PACKAGE_SCHEMA, decodeDoc, packageFields } from "./frontmatter.ts";
import type { FrontmatterDoc } from "./frontmatter.ts";

/** What this build writes, and the only stamp it reads: CLAUDE.md's "No users yet" says why. */
export const SAVE_FORMAT = 18;

/**
 * A save stamped at a format this build does not write, which nothing here touches: a newer
 * build's, which updating the app opens, or a pre-release build's (lower, or unstamped), which
 * no code reads.
 */
export class SaveFormatError extends Error {
  readonly writtenBy: "newer" | "pre-release";

  constructor(format: number | null) {
    const writtenBy = format !== null && format > SAVE_FORMAT ? "newer" : "pre-release";
    const stamp = format === null ? "no format stamp" : `format ${format}`;
    super(
      writtenBy === "newer"
        ? `this save was written by a newer IdleBiz (${stamp}, this build reads ${SAVE_FORMAT}) — update the app to open it`
        : `this save was made by a pre-release IdleBiz (${stamp}, this build reads ${SAVE_FORMAT}) — move it out of the save folder to start a new company`,
    );
    this.name = "SaveFormatError";
    this.writtenBy = writtenBy;
  }
}

const BudgetFieldsSchema = z.discriminatedUnion("budgetMode", [
  z.object({ budgetMode: z.literal("infinite") }),
  z.object({ budgetCapUsd: z.number().nonnegative(), budgetMode: z.literal("capped") }),
]);

const CompanyDocSchema = z.object({
  body: z.string(),
  fields: packageFields("company").extend({ description: z.string().min(1).optional() }),
  metadata: z.intersection(
    z.object({
      autopilot: z.boolean(),
      businessType: z.enum(BUSINESS_TYPE_IDS),
      createdAt: z.number(),
      format: z.literal(SAVE_FORMAT),
      founderName: z.string(),
      founderSpriteSeed: z.string(),
      leaderId: z.string().optional(),
      maxAgents: z.number().int().min(1),
      revenueUsd: z.number().optional(),
      ships: z.number().int().nonnegative(),
      spentUsd: z.number().nonnegative(),
      signsOffDeploy: z.boolean(),
      signsOffEmail: z.boolean().optional(),
      signsOffPayments: z.boolean(),
      users: z.number().optional(),
    }),
    BudgetFieldsSchema,
  ),
});

const budgetFields = (budget: Budget) =>
  (budget.mode === "capped"
    ? { budgetCapUsd: budget.capUsd, budgetMode: "capped" }
    : { budgetMode: "infinite" }) satisfies z.input<typeof BudgetFieldsSchema>;

const budgetOf = (m: z.output<typeof BudgetFieldsSchema>) =>
  (m.budgetMode === "capped"
    ? { capUsd: m.budgetCapUsd, mode: "capped" }
    : { mode: "infinite" }) satisfies Budget;

const standingOf = (m: {
  signsOffDeploy: boolean;
  signsOffEmail?: boolean | undefined;
  signsOffPayments: boolean;
}) => {
  const signs = {
    deploy: m.signsOffDeploy,
    email: m.signsOffEmail === true,
    payments: m.signsOffPayments,
  } satisfies Record<HoldRuleId, boolean>;

  return HOLD_RULE_IDS.filter((rule) => signs[rule]);
};

export const companyToDoc = (co: Company) => {
  const mission = co.mission === "" ? null : co.mission;

  return {
    body: mission === null ? `# ${co.name}\n` : `# ${co.name}\n\n${mission}\n`,
    fields: {
      description: mission ?? undefined,
      kind: "company",
      name: co.name,
      schema: PACKAGE_SCHEMA,
      slug: co.id,
    },
    metadata: {
      autopilot: co.autopilot,
      businessType: co.businessType,
      createdAt: co.createdAt,
      format: SAVE_FORMAT,
      founderName: co.founderName,
      founderSpriteSeed: co.founderSpriteSeed,
      leaderId: co.leaderId ?? undefined,
      maxAgents: co.maxAgents,
      revenueUsd: co.revenueUsd ?? undefined,
      ships: co.ships,
      spentUsd: co.spentUsd,
      signsOffDeploy: co.standingSignOffs.includes("deploy"),
      signsOffEmail: co.standingSignOffs.includes("email"),
      signsOffPayments: co.standingSignOffs.includes("payments"),
      users: co.users ?? undefined,
      ...budgetFields(co.budget),
    },
  } satisfies z.input<typeof CompanyDocSchema>;
};

const formatOf = (doc: FrontmatterDoc) => {
  const stamp = z.number().safeParse(doc.metadata.format);

  return stamp.success ? stamp.data : null;
};

export const docToCompany = (doc: FrontmatterDoc) => {
  const format = formatOf(doc);

  if (format !== SAVE_FORMAT) {
    throw new SaveFormatError(format);
  }

  const { fields, metadata: m } = decodeDoc(CompanyDocSchema, doc);

  return {
    autopilot: m.autopilot,
    budget: budgetOf(m),
    businessType: m.businessType,
    createdAt: m.createdAt,
    founderName: m.founderName,
    founderSpriteSeed: m.founderSpriteSeed,
    id: fields.slug,
    leaderId: m.leaderId ?? null,
    maxAgents: m.maxAgents,
    mission: fields.description ?? null,
    name: fields.name,
    revenueUsd: m.revenueUsd ?? null,
    ships: m.ships,
    spentUsd: m.spentUsd,
    standingSignOffs: standingOf(m),
    users: m.users ?? null,
    workspaceDir: sharedDir(),
  } satisfies Company;
};
