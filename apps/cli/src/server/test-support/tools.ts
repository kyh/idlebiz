import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { BlockedAsk } from "@repo/domain/domain";
import type { JsonValue } from "@repo/domain/json";
import type { DeployRequest, DeployResult } from "../vercel/deploy.ts";
import type { ChargeLink } from "../stripe/link-record.ts";
import * as store from "../store/store.ts";
import type { FoundingHire } from "../store/store.ts";
import { askBox } from "../agents/ask-box.ts";
import { unaskedIntegrations } from "./integrations.ts";
import { foundAcme, hire } from "./save.ts";
import type { ToolName } from "../tool-specs.ts";
import type { RunContext } from "../tools/define.ts";
import { noteConnected } from "../stripe-projects/connected.ts";
import { callTool } from "../tools/index.ts";
import { answerFetch } from "./network.ts";

/** What a call answers the agent, however it ended. */
export const answerText = async (ctx: RunContext, name: ToolName, raw: JsonValue) => {
  const { text } = await callTool(ctx, name, raw);

  return text;
};

/** A run by `employeeId` in a fresh company led by Mae, of two unless `more` join them. */
export const runAs = (employeeId: string, more: readonly FoundingHire[] = []) => {
  const company = foundAcme([hire("Mae", "General Manager"), hire("Priya"), ...more]);
  const employee = store.getEmployee(employeeId);

  if (!employee) {
    throw new Error(`no ${employeeId}`);
  }

  const asked: BlockedAsk[] = [];
  const assigned: string[] = [];

  const ctx: RunContext = {
    ...unaskedIntegrations,
    asks: askBox((ask) => asked.push(ask)),
    assign: (taskId, assigneeId) => {
      assigned.push(taskId);
      store.claimTask(taskId, assigneeId);
    },
    company,
    employee,
    run: { betId: null, origin: "founder", productId: null, runId: "run", taskId: "task" },
    runners: { pickRunner: () => "claude", restingRunner: () => null, signedIn: () => true },
  };

  return { asked, assigned, company, ctx };
};

export const BET = {
  budgetUsd: 3,
  hypothesis: "a post brings visitors",
  metric: "users",
  target: 50,
  title: "Launch post",
  windowHours: 48,
};

export const openBet = async (ctx: RunContext) => {
  await callTool(ctx, "open_bet", BET);
  const [bet] = store.listBets();

  if (!bet) {
    throw new Error("no bet opened");
  }

  return bet;
};

export const HANDOFF = { description: "write it", role: "engineer", title: "Draft the post" };

export const TOKEN = "vercel-secret-token";
export const VERCEL = { projectId: "prj_1", projectName: "acme-site", teamId: "team_1" };
export const BOUND_ACTION = "deploy acme to production on Vercel project acme-site";

export const DEPLOYED: Extract<DeployResult, { kind: "deployed" }> = {
  alias: null,
  kind: "deployed",
  url: "https://acme-1.vercel.app",
  visitors: { kind: "script-found" },
};

/** A run of Priya's on Acme whose deploys answer `result`, and what each deploy was asked. */
export const deployingRun = (result: DeployResult) => {
  const run = runAs("priya");
  const deploys: DeployRequest[] = [];

  const ctx: RunContext = {
    ...run.ctx,
    deploy: (req) => {
      deploys.push(req);

      return Promise.resolve(result);
    },
    run: { ...run.ctx.run, productId: "acme" },
    takesVercelToken: () => Promise.resolve(true),
  };

  return { ...run, ctx, deploys };
};

/** Vercel connected and Acme's project token in the vault, beside `keys`. */
export const connectVercel = (root: string, keys: Readonly<Record<string, string>> = {}) => {
  noteConnected("vercel");
  writeFileSync(path.join(root, "vault.json"), JSON.stringify({ ...keys, "VERCEL/acme": TOKEN }));
};

export const PAID_URL = "https://buy.stripe.com/pro";

/** The link create_payment_link keeps for "Pro plan" at $9 on Acme. */
export const PRO_LINK: ChargeLink = {
  betId: null,
  cents: 900,
  createdAt: 1,
  delivery: null,
  id: "plink_pro",
  livemode: true,
  name: "Pro plan",
  productId: "acme",
  state: { kind: "selling" },
  url: PAID_URL,
};

export interface StripeAnswer {
  status: number;
  body: JsonValue;
}

/**
 * Stripe behind its idempotency layer: the first answer to a key, a failure too, is what every
 * later request with that key gets back, marked replayed. A request carrying no key goes on to
 * the answers set before it.
 */
export const replayingStripe = (answer: (endpoint: string) => StripeAnswer) => {
  const answered = new Map<string, StripeAnswer>();
  answerFetch((url: string, init: RequestInit) => {
    const key = new Headers(init.headers).get("Idempotency-Key");

    if (key === null) {
      return;
    }

    const replay = answered.get(key);

    if (replay !== undefined) {
      return Promise.resolve(
        Response.json(replay.body, {
          headers: { "Idempotent-Replayed": "true" },
          status: replay.status,
        }),
      );
    }

    const fresh = answer(new URL(url).pathname);
    answered.set(key, fresh);

    return Promise.resolve(Response.json(fresh.body, { status: fresh.status }));
  });
};

export const revenueBet = (productId = "acme") =>
  store.openBet({ ...BET, metric: "revenue", productId, target: 20, title: "Paid tier" });

/** The print file the product's site serves, and its digest, which the founder signs for. */
export const DESIGN = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7]);
export const DESIGN_SHA = createHash("sha256").update(DESIGN).digest("hex");
export const LISTED_URL = "https://buy.stripe.com/tee";
