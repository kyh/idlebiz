import { z } from "zod";
import { isLead } from "@repo/domain/domain";
import type {
  BlockedAsk,
  Company,
  Employee,
  IntegrationKind,
  TaskOrigin,
} from "@repo/domain/domain";
import { BadRequestError, errorMessage } from "@repo/domain/errors";
import type { HoldRuleId } from "@repo/domain/hold-rules";
import type { JsonValue } from "@repo/domain/json";
import type { AskBox } from "../agents/ask-box.ts";
import type { RunnerPool } from "../agents/runner-pool.ts";
import { postToRoom } from "../company/room.ts";
import type { Deployer } from "../vercel/deploy.ts";
import type { DomainAttacher, DomainOfferReader } from "../vercel/domains.ts";
import type { DatabaseMaker } from "../neon/neon.ts";
import type { sendEmail } from "../mail/email.ts";
import { report } from "../lib/report.ts";
import type { openUnlockPage } from "../orders/unlock-page.ts";
import type { PrintFileRead } from "../printful/listing.ts";
import type { CatalogReader, PrintQuoter } from "../printful/api.ts";
import { RefusalError } from "../refusal.ts";
import * as store from "../store/store.ts";
import type { PaymentLinker, ShippedLinker, stripeAccess } from "../stripe/links.ts";
import type { ToolName, ToolOutcome, ToolSpec } from "../tool-specs.ts";
import type { makeVercelProject, renewVercelToken } from "../vercel/product-project.ts";
import type { productionHosts, takesToken } from "../vercel/projects.ts";
import type { EnvSetter } from "../vercel/env.ts";
import type { missingPermissions } from "../whop/key.ts";
import type { WhopOfferer } from "../whop/offers.ts";

/**
 * What only main can do for a tool call: every outward call made with one of the founder's keys,
 * which the run never holds. Boot makes the real ones; tests hand in fakes.
 */
export interface Integrations {
  /** Deploy to Vercel. */
  deploy: Deployer;
  /** Make a payment link on Stripe. */
  createPaymentLink: PaymentLinker;
  /** Ask Stripe whether the key still reaches what a tool needs, before a sign-off is spent on it. */
  stripeAccess: typeof stripeAccess;
  /** Set a product project's variable on Vercel. */
  setEnv: EnvSetter;
  /** Ask Vercel whether it still takes the token, before a sign-off is spent on a deploy. */
  takesVercelToken: typeof takesToken;
  /** Make the Vercel project a product deploys to, and bind it. */
  makeVercelProject: typeof makeVercelProject;
  /** Get another token for a product's Vercel project once Vercel turns its own away. */
  renewVercelToken: typeof renewVercelToken;
  /** Open the page a payment link sends its buyers to, as one of them would. */
  openUnlockPage: typeof openUnlockPage;
  /** Read a print file as Printful will, hashing what the product serves at its URL now. */
  readPrintFile: (url: string) => Promise<PrintFileRead>;
  /** Read Printful's catalog. */
  printCatalog: CatalogReader;
  /** Ask Printful what printing a listing and shipping it costs. */
  quotePrint: PrintQuoter;
  /** Make a print-on-demand item's payment link on Stripe. */
  createPrintLink: ShippedLinker;
  /** Read where a product's production deploys are served. */
  productionHosts: typeof productionHosts;
  /** Ask Vercel's registrar whether a domain is free and what it costs. */
  domainOffer: DomainOfferReader;
  /** Add a domain to a product's Vercel project. */
  attachDomain: DomainAttacher;
  /** Make a product's Postgres database on Neon. */
  createDatabase: DatabaseMaker;
  /** Send a mail as the company through Resend. */
  sendEmail: typeof sendEmail;
  /** Ask Whop what its key lacks for selling, before a sign-off is spent on it. */
  whopMissing: typeof missingPermissions;
  /** Put a product up for sale on Whop, its files included. */
  sellOnWhop: WhopOfferer;
}

/** What a tool call acts on behalf of: who is running, for what, and what only main can do for it. */
export interface RunContext extends Integrations {
  employee: Employee;
  company: Company;
  run: {
    runId: string;
    taskId: string;
    productId: string | null;
    betId: string | null;
    origin: TaskOrigin;
  };
  asks: AskBox;
  runners: Pick<RunnerPool, "pickRunner" | "restingRunner" | "signedIn">;
  /** Queue a task for a teammate; a busy one picks it up on a later tick. */
  assign: (taskId: string, employeeId: string) => void;
}

/** A tool ready to be called, by its name, with whatever the agent sent. */
export type Tool = (ctx: RunContext, name: ToolName, raw: JsonValue) => Promise<ToolOutcome>;

class HeldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HeldError";
  }
}

/**
 * An implementation bound to its spec, so the body it receives is the one the spec parses, and
 * every way the call ends is an outcome its verb exits by. What the implementation returns is
 * done. The lead's tools turn anyone else away, and the store's refusals, written as the sentence
 * the agent should read, are refused; a hold for the founder is held. A body that does not parse
 * is the caller's error. A fault answers too, so the run can go on, but is reported.
 */
export const define =
  <B extends z.ZodType>(
    spec: ToolSpec<B>,
    run: (ctx: RunContext, body: z.infer<B>) => string | Promise<string>,
  ): Tool =>
  async (ctx, name, raw) => {
    if (spec.leadOnly !== null && !isLead(ctx.company, ctx.employee)) {
      return { kind: "refused", text: spec.leadOnly };
    }

    const body = spec.body.safeParse(raw);

    if (!body.success) {
      throw new BadRequestError(z.prettifyError(body.error));
    }

    try {
      return { kind: "done", text: await run(ctx, body.data) };
    } catch (error) {
      if (error instanceof HeldError) {
        return { kind: "held", text: error.message };
      }

      if (error instanceof RefusalError) {
        return { kind: "refused", text: error.message };
      }

      report(`tool ${name}`, error);

      return { kind: "fault", text: errorMessage(error) };
    }
  };

export const post = (ctx: RunContext, text: string, to: string | null = null) => {
  postToRoom({ id: ctx.employee.id, kind: "employee" }, text, to);
};

/** The product a tool means: the one it names, else the run's own, else the one waited on longest. */
export const productFor = (ctx: RunContext, named: string | undefined) =>
  named ?? ctx.run.productId ?? store.attentionProduct()?.id ?? null;

const UNSENT =
  "The founder was not asked: this run already asked them something, and only a run's first ask reaches them. Note it, and try again once they answer.";

/**
 * Leave the founder `ask` and answer `sent`. Only a run's first ask reaches them, so one that
 * does not is refused, after `why` it was needed. `refused` is the credential a vendor turned away,
 * when that is why.
 */
export const askFounder = (
  ctx: RunContext,
  ask: BlockedAsk,
  sent: string,
  why = "",
  refused?: string,
) => {
  if (!ctx.asks.raise(ask, refused)) {
    throw new RefusalError(`${why} ${UNSENT}`.trim());
  }

  return sent;
};

const holdOnFounder = (
  ctx: RunContext,
  ask: BlockedAsk,
  sent: string,
  why: string,
  refused?: string,
): never => {
  throw new HeldError(askFounder(ctx, ask, sent, why, refused));
};

/**
 * Spend the founder's sign-off on `action` in this task, or ask them for it and
 * hold the call. The action is the approval's key, so it reads as what is signed.
 */
export const requireSignOff = (ctx: RunContext, action: string, rule: HoldRuleId) => {
  if (store.consumeApproval(ctx.run.taskId, action)) {
    return;
  }

  const held = `Held for the founder's sign-off on "${action}".`;
  holdOnFounder(
    ctx,
    { command: action, rule, type: "approval" },
    `${held} End your turn: the task resumes on their answer, and calling the tool again then runs it.`,
    held,
  );
};

/** Ask the founder for an integration, holding the call with what the agent should read. */
export const needIntegration = (
  ctx: RunContext,
  integration: IntegrationKind,
  reason: string,
  sent: string,
  why: string,
  refused?: string,
): never => holdOnFounder(ctx, { integration, reason, type: "integration" }, sent, why, refused);
