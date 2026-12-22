import { readFileSync } from "node:fs";
import path from "node:path";
import { atomicWrite, moveDir, readJsonFile, readJsonlTail, writeJsonFile } from "../lib/fs.ts";
import { report } from "../lib/report.ts";
import {
  companyFile,
  employeeFile,
  employeeRunStateFile,
  tasksDir,
  taskFile,
  shippedDir,
  productFile,
  betFile,
  routineFile,
  chatFile,
} from "../paths.ts";
import { serializeDoc } from "./frontmatter.ts";
import { z } from "zod";
import { betToDoc } from "./bet-codec.ts";
import { productToDoc } from "./product-codec.ts";
import { taskToDoc } from "./task-codec.ts";
import { companyToDoc } from "./company-codec.ts";
import { employeeToDoc } from "./employee-codec.ts";
import { routineToDoc } from "./routine-codec.ts";
import { DEFAULT_POLICY } from "@repo/domain/bets";
import type { Bet, PolicyParams } from "@repo/domain/bets";
import type { ChargeLink, Listing } from "../stripe/link-record.ts";
import type { WhopOffer } from "../whop/offer-record.ts";
import type { Order } from "../orders/order.ts";
import type { Digest } from "@repo/domain/digest";
import type {
  Company,
  Employee,
  Product,
  Routine,
  Task,
  TaskStatus,
  TeamMessage,
} from "@repo/domain/domain";
import {
  HISTORY_TASK_STATUSES,
  LastShipSchema,
  RunMetricsSchema,
  SpeakerSchema,
} from "@repo/domain/domain";

const GrantSchema = z.object({ grantedAt: z.number(), key: z.string(), taskId: z.string() });

export type Grant = z.infer<typeof GrantSchema>;

export const GrantsSchema = z.array(GrantSchema);

export const ProposalEndSchema = z.object({
  briefedAt: z.number(),
  employeeId: z.string(),
  endedAt: z.number(),
});

export type ProposalEnd = z.infer<typeof ProposalEndSchema>;

export const QuietBetsSchema = z.record(z.string(), z.number());

export interface ActiveCompany {
  company: Company;
  employees: Employee[];
  tasks: Task[];
  shipped: Task[] | null;
  products: Product[];
  listings: Listing[];
  pendingListings: Set<string>;
  links: ChargeLink[];
  offers: WhopOffer[];
  orders: Order[];
  grants: Grant[];
  bets: Bet[];
  policy: PolicyParams;
  routines: Routine[];
  chat: TeamMessage[];
  recentShips: string[];
  lastProposal: ProposalEnd | null;
  quietBets: ReadonlyMap<string, number>;
  sinceLastLook: Digest | null;
}

interface Cache {
  active: ActiveCompany | null;
  nextActivityId: number;
  nextTeamMessageId: number;
}

let cache: Cache | null = null;

export const freshCache = () => {
  const fresh: Cache = { active: null, nextActivityId: 1, nextTeamMessageId: 1 };
  cache = fresh;

  return fresh;
};

export const c = () => {
  if (!cache) {
    throw new Error("store not initialized");
  }

  return cache;
};

export const nextId = (counter: "nextActivityId" | "nextTeamMessageId") => {
  const id = c()[counter];
  c()[counter] = id + 1;

  return id;
};

export const maybeCurrent = () => c().active;

export const current = () => {
  const company = c().active;

  if (!company) {
    throw new Error("no company is loaded");
  }

  return company;
};

export const emptyCompany = (company: Company) => {
  const active: ActiveCompany = {
    bets: [],
    chat: [],
    company,
    employees: [],
    grants: [],
    lastProposal: null,
    links: [],
    listings: [],
    offers: [],
    orders: [],
    pendingListings: new Set(),
    policy: DEFAULT_POLICY,
    products: [],
    quietBets: new Map(),
    recentShips: [],
    routines: [],
    shipped: null,
    sinceLastLook: null,
    tasks: [],
  };

  return active;
};

interface Owned {
  id: string;
}

const patchedRow = <T extends Owned>(list: T[], id: string, patch: Partial<T>) => {
  const idx = list.findIndex((row) => row.id === id);
  const cur = list[idx];

  if (!cur) {
    throw new Error(`nothing to patch at "${id}"`);
  }

  return { idx, next: { ...cur, ...patch, id: cur.id } };
};

export const patchIn = <T extends Owned>(
  list: T[],
  id: string,
  patch: Partial<T>,
  save: (row: T) => void,
) => {
  const { idx, next } = patchedRow(list, id, patch);
  save(next);
  list[idx] = next;

  return next;
};

export const recordIn = <T extends Owned>(
  list: T[],
  id: string,
  patch: Partial<T>,
  save: (row: T) => void,
) => {
  const { idx, next } = patchedRow(list, id, patch);

  try {
    save(next);
  } finally {
    list[idx] = next;
  }

  return next;
};

const RunStateSchema = z.object({
  instructionsDigest: z.string().nullable(),
  lastRunMetrics: RunMetricsSchema.nullable(),
  lastShip: LastShipSchema.nullable(),
  sessionId: z.string().nullable(),
  sessionWorkspace: z.string().nullable(),
});

export const saveRunState = (e: Employee) => {
  const state: z.infer<typeof RunStateSchema> = {
    instructionsDigest: e.instructionsDigest,
    lastRunMetrics: e.lastRunMetrics,
    lastShip: e.lastShip,
    sessionId: e.session?.id ?? null,
    sessionWorkspace: e.session?.workspace ?? null,
  };

  writeJsonFile(employeeRunStateFile(e.id), state);
};

export const withRunState = (e: Employee): Employee => {
  const state = readJsonFile(employeeRunStateFile(e.id), RunStateSchema);

  if (state === null) {
    return e;
  }

  const { instructionsDigest, lastRunMetrics, lastShip, sessionId, sessionWorkspace } = state;

  const session =
    sessionId === null || sessionWorkspace === null
      ? null
      : { id: sessionId, workspace: sessionWorkspace };

  return { ...e, instructionsDigest, lastRunMetrics, lastShip, session };
};

const readTextIfPresent = (file: string) => {
  try {
    return readFileSync(file, "utf-8");
  } catch {
    return null;
  }
};

export const saveCompany = (co: Company) => {
  atomicWrite(companyFile(), serializeDoc(companyToDoc(co)), { durable: true });
};

export const saveEmployee = (e: Employee, opts: { onlyIfChanged?: boolean } = {}) => {
  const { company, products } = current();
  const file = employeeFile(e.id);
  const text = serializeDoc(employeeToDoc(e, company, products));

  if (opts.onlyIfChanged && readTextIfPresent(file) === text) {
    return;
  }

  atomicWrite(file, text);
};

export const saveTask = (t: Task) => {
  atomicWrite(taskFile(t.id), serializeDoc(taskToDoc(t)));
};

export const saveProduct = (p: Product) => {
  atomicWrite(productFile(p.id), serializeDoc(productToDoc(p)));
};

export const saveBet = (b: Bet) => {
  atomicWrite(betFile(b.id), serializeDoc(betToDoc(b)));
};

export const saveRoutine = (r: Routine) => {
  atomicWrite(routineFile(r.id), serializeDoc(routineToDoc(r)));
};

export const shelve = (t: Task) => {
  moveDir(path.join(tasksDir(), t.id), path.join(shippedDir(), t.id));
};

const HISTORY: ReadonlySet<TaskStatus> = new Set(HISTORY_TASK_STATUSES);
export const isHistory = (t: Task) => HISTORY.has(t.state.kind);

export const shelveClosed = (t: Task) => {
  try {
    shelve(t);
  } catch (error) {
    report(`shelve ${t.id}`, error);

    return false;
  }

  const active = current();
  const idx = active.tasks.findIndex((task) => task.id === t.id);

  if (idx !== -1) {
    active.tasks.splice(idx, 1);
  }

  active.shipped?.push(t);

  return true;
};

export const TEAM_CHAT_RING = 200;

const PersistedTeamMessageSchema = z.object({
  createdAt: z.number(),
  from: SpeakerSchema,
  text: z.string(),
});

export const loadRecentChat = (active: ActiveCompany) => {
  const rows = readJsonlTail(chatFile(), PersistedTeamMessageSchema, TEAM_CHAT_RING);
  active.chat = rows.map((row) => ({ ...row, id: nextId("nextTeamMessageId") }));
};
