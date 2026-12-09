import { readJsonFileForUpdate, writeJsonFile } from "../lib/fs.ts";
import { approvalsFile } from "../paths.ts";
import { skip } from "./load.ts";
import type { RoutineDefinition } from "../prompts/routines.ts";
import type { Budget, Company, Routine } from "@repo/domain/domain";
import { HOLD_RULE_IDS } from "@repo/domain/hold-rules";
import type { HoldRuleId } from "@repo/domain/hold-rules";
import { GrantsSchema, current, maybeCurrent, patchIn, saveCompany, saveRoutine } from "./state.ts";
import type { ActiveCompany, Grant } from "./state.ts";

/** The company this launch runs; null before one is founded. */
export const getCompany = () => maybeCurrent()?.company ?? null;

export const requireCompany = () => current().company;

const patchCompany = (patch: Partial<Company>) => {
  const active = current();
  const co = active.company;
  const next = { ...co, ...patch, id: co.id };
  saveCompany(next);
  active.company = next;

  return next;
};

export const recordCompany = (patch: Partial<Company>) => {
  const active = current();
  const co = active.company;
  const next = { ...co, ...patch, id: co.id };

  try {
    saveCompany(next);
  } finally {
    active.company = next;
  }

  return next;
};

export const setMaxAgents = (maxAgents: number) =>
  patchCompany({ maxAgents: Math.max(1, Math.round(maxAgents)) });

export const setAutopilot = (on: boolean) => patchCompany({ autopilot: on });

/** Sign off on every approval under `rule` in advance, or stop. */
export const setStandingSignOff = (rule: HoldRuleId, on: boolean) => {
  const standing = new Set(current().company.standingSignOffs);

  if (on) {
    standing.add(rule);
  } else {
    standing.delete(rule);
  }

  return patchCompany({ standingSignOffs: HOLD_RULE_IDS.filter((r) => standing.has(r)) });
};

const writeGrants = (grants: Grant[]) => {
  const active = current();
  readJsonFileForUpdate(approvalsFile(), GrantsSchema);
  writeJsonFile(approvalsFile(), grants, { durable: true });
  active.grants = grants;
};

export const readGrants = () => {
  try {
    return (readJsonFileForUpdate(approvalsFile(), GrantsSchema) ?? []) satisfies Grant[];
  } catch (error) {
    skip("approvals", approvalsFile(), error);

    return [];
  }
};

export const grantApproval = (taskId: string, key: string) => {
  const { grants } = current();

  if (!grants.some((g) => g.taskId === taskId && g.key === key)) {
    writeGrants([...grants, { grantedAt: Date.now(), key, taskId }]);
  }
};

export const holdsApproval = (taskId: string) => current().grants.some((g) => g.taskId === taskId);

/** Spend the sign-off, if this task holds one for exactly this. */
export const consumeApproval = (taskId: string, key: string) => {
  const { grants } = current();
  const held = grants.find((g) => g.taskId === taskId && g.key === key);

  if (!held) {
    return false;
  }

  writeGrants(grants.filter((g) => g !== held));

  return true;
};

/** A task that has ended takes its unused sign-offs with it. */
export const revokeApprovals = (taskId: string) => {
  const { grants } = current();

  if (grants.some((g) => g.taskId === taskId)) {
    writeGrants(grants.filter((g) => g.taskId !== taskId));
  }
};

export const dropEndedGrants = (active: ActiveCompany) => {
  const ended = new Set(
    active.tasks
      .filter((t) => t.state.kind === "dead" || t.state.kind === "blocked")
      .map((t) => t.id),
  );

  const kept = active.grants.filter((g) => !ended.has(g.taskId));

  if (kept.length < active.grants.length) {
    writeGrants(kept);
  }
};

export const addSpend = (totalUsd: number, costUsd: number) =>
  Math.round((totalUsd + Math.max(0, costUsd)) * 10_000) / 10_000;

export const recordSpend = (costUsd: number) =>
  recordCompany({ spentUsd: addSpend(current().company.spentUsd, costUsd) });

export const setBudget = (budget: Budget) => patchCompany({ budget });

export const resetSpend = () => patchCompany({ spentUsd: 0 });

export interface MetricsSnapshot {
  users: number | null;
  revenue: number | null;
}

interface MetricsPatch {
  users?: number;
  revenueUsd?: number;
}

export const metricsPatch = (
  held: { users: number | null; revenueUsd: number | null },
  snapshot: MetricsSnapshot,
) => {
  const patch: MetricsPatch = {};

  if (snapshot.users !== null) {
    const users = Math.max(0, Math.round(snapshot.users));

    if (users !== held.users) {
      patch.users = users;
    }
  }

  if (snapshot.revenue !== null) {
    const revenueUsd = Math.round(snapshot.revenue * 100) / 100;

    if (revenueUsd !== held.revenueUsd) {
      patch.revenueUsd = revenueUsd;
    }
  }

  return patch;
};

export const setRealMetrics = (snapshot: MetricsSnapshot) => {
  const co = current().company;
  const patch = metricsPatch(co, snapshot);

  return Object.keys(patch).length === 0 ? co : patchCompany(patch);
};

export const routineRecord = (input: RoutineDefinition, id: string) =>
  ({
    id,
    instruction: input.instruction,
    intervalHours: input.intervalHours,
    lastRunAt: null,
    name: input.name,
    role: input.role,
  }) satisfies Routine;

export const listRoutines = () => [...current().routines] satisfies Routine[];

export const markRoutineRun = (routineId: string) => {
  patchIn(current().routines, routineId, { lastRunAt: Date.now() }, saveRoutine);
};
