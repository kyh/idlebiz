import { unreachable } from "@repo/domain/errors";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  appendJsonl,
  atomicWrite,
  moveDir,
  readJsonFile,
  readJsonFileForUpdate,
  readJsonlTail,
  writeJsonFile,
} from "../lib/fs.ts";
import { report } from "../lib/report.ts";
import {
  rootDir,
  ensureAppDirs,
  companyDir,
  companyFile,
  sharedDir,
  activityFile,
  recentShipsFile,
  sinceLastLookFile,
  lastProposalFile,
  agentsDir,
  approvalsFile,
  alumniDir,
  employeeAgentDir,
  employeeFile,
  employeeRunStateFile,
  employeeMemoryDir,
  tasksDir,
  taskFile,
  shippedDir,
  shippedTaskFile,
  productsDir,
  productFile,
  productWorkspace,
  linkFile,
  linksDir,
  listingsDir,
  listingFile,
  ordersDir,
  orderFile,
  ordersCursorFile,
  retiredDir,
  betsDir,
  betFile,
  policyFile,
  routinesDir,
  routineFile,
  chatFile,
} from "../paths.ts";
import { parseDoc, serializeDoc, slugify } from "./frontmatter.ts";
import type { FrontmatterDoc } from "./frontmatter.ts";
import {
  byAge,
  holdsPackage,
  loadPackages,
  loadRecords,
  loadReport,
  resetLoadReport,
  safeReaddir,
  skip,
} from "./load.ts";
import { archiveTo, heldIn, uniqueSlug } from "./slugs.ts";
import { z } from "zod";
import { continuationBrief } from "../prompts/briefs.ts";
import { defaultRoutines } from "../prompts/routines.ts";
import type { RoutineDefinition } from "../prompts/routines.ts";
import { betToDoc, docToBet } from "./bet-codec.ts";
import { docToProduct, productToDoc } from "./product-codec.ts";
import { docToTask, taskToDoc } from "./task-codec.ts";
import { companyToDoc, docToCompany } from "./company-codec.ts";
import { docToEmployee, employeeBody, employeeToDoc } from "./employee-codec.ts";
import { docToRoutine, routineToDoc } from "./routine-codec.ts";
import {
  DEFAULT_POLICY,
  MAX_LIVE_BETS_PER_PRODUCT,
  MAX_LIVE_PRODUCTS,
  PolicyParamsSchema,
  claimsCollide,
  defaultLandingPath,
  dream,
  holdsItsPath,
  isClosed,
  judge,
  namedPathRefusal,
  portfolioHasRoom,
  productHasRoom,
  windowEnd,
} from "@repo/domain/bets";
import type { Bet, PolicyParams } from "@repo/domain/bets";
import { ChargeLinkSchema, ListingSchema } from "../stripe/link-record.ts";
import type { ChargeLink, CompanyLink, LinkState, Listing } from "../stripe/link-record.ts";
import { OrderSchema } from "../orders/order.ts";
import type { Order, Sale } from "../orders/order.ts";
import { RefusalError } from "../refusal.ts";
import { emptyDigest, foldDigest } from "./digest.ts";
import { DigestSchema } from "@repo/domain/digest";
import type { Digest } from "@repo/domain/digest";
import type {
  ActionAsk,
  Budget,
  BusinessTypeId,
  Company,
  Employee,
  OpenTaskStatus,
  OrderCard,
  OrderCardSubject,
  Product,
  ProductDraft,
  Routine,
  RunOrigin,
  Speaker,
  Task,
  TaskIn,
  TaskPriority,
  TaskProvenance,
  TaskState,
  TaskStatus,
  TeamMessage,
  VercelBinding,
} from "@repo/domain/domain";
import type { RunnerId } from "@repo/domain/runners";
import { HOLD_RULE_IDS } from "@repo/domain/hold-rules";
import type { HoldRuleId } from "@repo/domain/hold-rules";
import {
  DEFAULT_MAX_AGENTS,
  HISTORY_TASK_STATUSES,
  LastShipSchema,
  ProductDraftSchema,
  RunMetricsSchema,
  SpeakerSchema,
  UNNAMED_PRODUCT_DESCRIPTION,
  afterFailure,
  entering,
  leadOf,
  taskIn,
} from "@repo/domain/domain";
import type { ActivityEvent, PersistedActivity } from "@repo/domain/activity";

const GrantSchema = z.object({ grantedAt: z.number(), key: z.string(), taskId: z.string() });

type Grant = z.infer<typeof GrantSchema>;

const GrantsSchema = z.array(GrantSchema);

const ProposalEndSchema = z.object({
  briefedAt: z.number(),
  employeeId: z.string(),
  endedAt: z.number(),
});

type ProposalEnd = z.infer<typeof ProposalEndSchema>;

interface ActiveCompany {
  company: Company;
  employees: Employee[];
  tasks: Task[];
  shipped: Task[] | null;
  products: Product[];
  listings: Listing[];
  pendingListings: Set<string>;
  links: ChargeLink[];
  orders: Order[];
  grants: Grant[];
  bets: Bet[];
  policy: PolicyParams;
  routines: Routine[];
  chat: TeamMessage[];
  recentShips: string[];
  lastProposal: ProposalEnd | null;
  sinceLastLook: Digest | null;
}

interface Cache {
  active: ActiveCompany | null;
  nextActivityId: number;
  nextTeamMessageId: number;
}

let cache: Cache | null = null;

const c = () => {
  if (!cache) {
    throw new Error("store not initialized");
  }

  return cache;
};

const nextId = (counter: "nextActivityId" | "nextTeamMessageId") => {
  const id = c()[counter];
  c()[counter] = id + 1;

  return id;
};

const maybeCurrent = () => c().active;

const current = () => {
  const company = c().active;

  if (!company) {
    throw new Error("no company is loaded");
  }

  return company;
};

const emptyCompany = (company: Company) => {
  const active: ActiveCompany = {
    bets: [],
    chat: [],
    company,
    employees: [],
    grants: [],
    lastProposal: null,
    links: [],
    listings: [],
    orders: [],
    pendingListings: new Set(),
    policy: DEFAULT_POLICY,
    products: [],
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

const patchIn = <T extends Owned>(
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

const recordIn = <T extends Owned>(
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

const saveRunState = (e: Employee) => {
  const state: z.infer<typeof RunStateSchema> = {
    instructionsDigest: e.instructionsDigest,
    lastRunMetrics: e.lastRunMetrics,
    lastShip: e.lastShip,
    sessionId: e.session?.id ?? null,
    sessionWorkspace: e.session?.workspace ?? null,
  };

  writeJsonFile(employeeRunStateFile(e.id), state);
};

const withRunState = (e: Employee) => {
  const state = readJsonFile(employeeRunStateFile(e.id), RunStateSchema);

  if (state === null) {
    return e;
  }

  const { instructionsDigest, lastRunMetrics, lastShip, sessionId, sessionWorkspace } = state;

  const session =
    sessionId === null || sessionWorkspace === null
      ? null
      : { id: sessionId, workspace: sessionWorkspace };

  return { ...e, instructionsDigest, lastRunMetrics, lastShip, session } satisfies Employee;
};

const readTextIfPresent = (file: string) => {
  try {
    return readFileSync(file, "utf-8");
  } catch {
    return null;
  }
};

const saveCompany = (co: Company) => {
  atomicWrite(companyFile(), serializeDoc(companyToDoc(co)), { durable: true });
};

const saveEmployee = (e: Employee, opts: { onlyIfChanged?: boolean } = {}) => {
  const { company, products } = current();
  const file = employeeFile(e.id);
  const text = serializeDoc(employeeToDoc(e, company, products));

  if (opts.onlyIfChanged && readTextIfPresent(file) === text) {
    return;
  }

  atomicWrite(file, text);
};

const saveTask = (t: Task) => {
  atomicWrite(taskFile(t.id), serializeDoc(taskToDoc(t)));
};

const saveProduct = (p: Product) => {
  atomicWrite(productFile(p.id), serializeDoc(productToDoc(p)));
};

const saveBet = (b: Bet) => {
  atomicWrite(betFile(b.id), serializeDoc(betToDoc(b)));
};

const saveRoutine = (r: Routine) => {
  atomicWrite(routineFile(r.id), serializeDoc(routineToDoc(r)));
};

const shelve = (t: Task) => {
  moveDir(path.join(tasksDir(), t.id), path.join(shippedDir(), t.id));
};

const HISTORY: ReadonlySet<TaskStatus> = new Set(HISTORY_TASK_STATUSES);
const isHistory = (t: Task) => HISTORY.has(t.state.kind);

const shelveClosed = (t: Task) => {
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

export { loadReport } from "./load.ts";

/** Report a file boot needed but could not read, alongside the packages the store skipped. */
export { skip as noteUnreadable } from "./load.ts";

const TEAM_CHAT_RING = 200;

const PersistedTeamMessageSchema = z.object({
  createdAt: z.number(),
  from: SpeakerSchema,
  text: z.string(),
});

const loadRecentChat = (active: ActiveCompany) => {
  const rows = readJsonlTail(chatFile(), PersistedTeamMessageSchema, TEAM_CHAT_RING);
  active.chat = rows.map((row) => ({ ...row, id: nextId("nextTeamMessageId") }));
};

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

const recordCompany = (patch: Partial<Company>) => {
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

const readGrants = () => {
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

const dropEndedGrants = (active: ActiveCompany) => {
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

const addSpend = (totalUsd: number, costUsd: number) =>
  Math.round((totalUsd + Math.max(0, costUsd)) * 10_000) / 10_000;

export const recordSpend = (costUsd: number) =>
  recordCompany({ spentUsd: addSpend(current().company.spentUsd, costUsd) });

export const setBudget = (budget: Budget) => patchCompany({ budget });

export const resetSpend = () => patchCompany({ spentUsd: 0 });

interface MetricsSnapshot {
  users: number | null;
  revenue: number | null;
}

interface MetricsPatch {
  users?: number;
  revenueUsd?: number;
}

const metricsPatch = (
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

const routineRecord = (input: RoutineDefinition, id: string) =>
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

export interface FoundingHire {
  name: string;
  role: string;
  title: string;
  persona: string;
  runner: RunnerId;
  spriteSeed: string;
}

type EmployeeInput = FoundingHire & { deskIndex: number };

const employeeRecord = (input: EmployeeInput, id: string) =>
  ({
    createdAt: Date.now(),
    deskIndex: input.deskIndex,
    id,
    instructionsDigest: null,
    lastRunMetrics: null,
    lastShip: null,
    name: input.name,
    persona: input.persona,
    role: input.role,
    runner: input.runner,
    session: null,
    spriteSeed: input.spriteSeed,
    status: "idle",
    title: input.title,
  }) satisfies Employee;

export const createEmployee = (hire: EmployeeInput) => {
  const { company, employees: list } = current();

  if (list.length >= company.maxAgents) {
    throw new RefusalError(`the office is at its ${company.maxAgents}-seat cap`);
  }

  const id = uniqueSlug(
    hire.name,
    list.map((e) => e.id),
    heldIn(agentsDir(), alumniDir()),
  );

  const employee = employeeRecord(hire, id);
  mkdirSync(employeeMemoryDir(id), { recursive: true });
  saveEmployee(employee);
  list.push(employee);

  return employee;
};

export const getEmployee = (id: string) =>
  maybeCurrent()?.employees.find((employee) => employee.id === id) ?? null;

export const employeeInstructions = (employeeId: string) => {
  const e = getEmployee(employeeId);

  if (!e) {
    throw new RefusalError(`employee ${employeeId} not found`);
  }

  const { company, products } = current();

  return employeeBody(e, company, products);
};

export const listEmployees = () => [...current().employees] satisfies Employee[];

/** A run started or settled. Memory only: a fresh boot has no live runs, so disk would only lie. */
export const setEmployeeStatus = (id: string, status: Employee["status"]) => {
  const emp = getEmployee(id);

  if (emp) {
    emp.status = status;
  }
};

/**
 * A run ended: keep the session to resume, what it was told, and where the real numbers
 * stood, for the next brief to measure from.
 */
export const noteRunEnd = (
  id: string,
  session: Pick<Employee, "session" | "instructionsDigest">,
) => {
  const { active } = c();

  if (!active) {
    return;
  }

  const { revenueUsd, users } = active.company;
  const lastRunMetrics = { at: Date.now(), revenueUsd, users };
  recordIn(active.employees, id, { ...session, lastRunMetrics }, saveRunState);
};

const newestFirst = (a: Task, b: Task) => b.createdAt - a.createdAt;

const shippedOf = (active: ActiveCompany) => {
  active.shipped ??= loadPackages("task", shippedDir(), shippedTaskFile, docToTask);

  return active.shipped;
};

export const listShippedTasks = () => shippedOf(current()).toSorted(newestFirst);

const RELEASED = " was released";

const rehomed = (t: Task, leaverName: string, lead: string | null, now: number) => {
  const dropped = () =>
    ({
      ...t,
      ...entering({ kind: "dropped", reason: `${leaverName}${RELEASED}` }, now),
    }) satisfies Task;

  switch (t.state.kind) {
    case "todo":
    case "queued": {
      return (
        t.betId !== null && t.answers !== null ? { ...t, assigneeId: lead } : dropped()
      ) satisfies Task | null;
    }

    case "blocked": {
      return (t.betId === null ? dropped() : { ...t, assigneeId: lead }) satisfies Task | null;
    }

    case "dead": {
      return { ...t, assigneeId: lead } satisfies Task | null;
    }

    case "running":
    case "done":
    case "superseded":
    case "settled":
    case "dropped": {
      return null;
    }

    default: {
      return unreachable(t.state);
    }
  }
};

interface HandedOver {
  rehomed: number;
  dropped: number;
}

const handOver = (active: ActiveCompany, leaverId: string, leaverName: string) => {
  const lead = active.company.leaderId;
  const now = Date.now();
  const moved: HandedOver = { dropped: 0, rehomed: 0 };

  for (const t of active.tasks.filter((task) => task.assigneeId === leaverId)) {
    const next = rehomed(t, leaverName, lead, now);

    if (!next) {
      continue;
    }

    try {
      recordIn(active.tasks, t.id, next, saveTask);

      if (isHistory(next)) {
        shelveClosed(next);
        moved.dropped += 1;
      } else {
        moved.rehomed += 1;
      }
    } catch (error) {
      report(`hand over task ${t.id}`, error);
    }
  }

  return moved;
};

/** Archive the employee package and hand their open work on, as `handOver` counts it. The lead stays. */
export const archiveEmployee = (employeeId: string) => {
  const emp = getEmployee(employeeId);

  if (!emp) {
    return null;
  }

  const active = current();

  if (active.company.leaderId === employeeId) {
    throw new RefusalError(`${emp.name} leads the team, and a lead is never released.`);
  }

  moveDir(employeeAgentDir(employeeId), archiveTo(alumniDir(), employeeId));
  const idx = active.employees.findIndex((e) => e.id === employeeId);

  if (idx !== -1) {
    active.employees.splice(idx, 1);
  }

  return { employee: emp, ...handOver(active, employeeId, emp.name) } satisfies
    | ({ employee: Employee } & HandedOver)
    | null;
};

const newProduct = (id: string, named: Pick<Product, "createdAt" | "description" | "name">) =>
  ({
    ...named,
    id,
    lastShipAt: null,
    revenueUsd: null,
    ships: 0,
    users: null,
    vercel: null,
    workspaceDir: productWorkspace(id),
  }) satisfies Product;

const firstProduct = (co: Company) =>
  newProduct(uniqueSlug(co.name, [], heldIn(productsDir(), retiredDir())), {
    createdAt: co.createdAt,
    description: co.mission ?? UNNAMED_PRODUCT_DESCRIPTION,
    name: co.name,
  });

export const getProduct = (id: string) =>
  maybeCurrent()?.products.find((product) => product.id === id) ?? null;

export const requireProduct = (id: string) => {
  const p = getProduct(id);

  if (!p) {
    throw new RefusalError(`no product ${id}`);
  }

  return p;
};

export const listProducts = () => [...current().products] satisfies Product[];

/**
 * Whether `id` is a product of this company, live, retired or one boot could not read: a
 * retired product's paid orders still ship, and an unread one's are kept for when it reads again.
 */
export const madeProduct = (id: string) =>
  current().products.some((product) => product.id === id) ||
  [productsDir(), retiredDir()].some((dir) => safeReaddir(dir).includes(id));

/**
 * Whether `id` was retired: its package sits under retired/ and none under products/. A product
 * boot could not read is missing from the loaded ones but still in products/, so it never reads
 * as retired, and its payment links are never switched off for it.
 */
export const isRetiredProduct = (id: string) =>
  heldIn(retiredDir())(id) && !heldIn(productsDir())(id);

const requireMadeProduct = (id: string) => {
  if (!madeProduct(id)) {
    throw new RefusalError(`no product ${id}`);
  }
};

const patchProduct = (id: string, patch: Partial<Product>) =>
  patchIn(current().products, id, patch, saveProduct);

/** Past the cap a new product has to replace a killed one, whoever starts it: the founder's panel too. */
export const createProduct = (named: ProductDraft) => {
  const { products: list } = current();

  if (!portfolioHasRoom(list.length)) {
    throw new RefusalError(
      `The company already runs ${MAX_LIVE_PRODUCTS} products; kill_product one before starting another.`,
    );
  }

  const id = uniqueSlug(
    named.name,
    list.map((p) => p.id),
    heldIn(productsDir(), retiredDir()),
  );

  const product = newProduct(id, {
    createdAt: Date.now(),
    description: named.description.trim(),
    name: named.name.trim(),
  });

  mkdirSync(product.workspaceDir, { recursive: true });
  saveProduct(product);
  list.push(product);

  for (const e of listEmployees()) {
    saveEmployee(e);
  }

  return product;
};

/** What a tool is told when it names a product the company does not have. */
export const noSuchProduct = (productId: string) =>
  `No product "${productId}" here — the products are ${listProducts()
    .map((p) => p.id)
    .join(", ")}.`;

/**
 * Give a live product the name and description the lead picked for it. Its slug stays, since
 * its workspace, bets, links and orders are all keyed by it.
 */
export const nameProduct = (productId: string, named: ProductDraft) => {
  if (getProduct(productId) === null) {
    throw new RefusalError(
      isRetiredProduct(productId)
        ? `${productId} is retired: name a live product.`
        : noSuchProduct(productId),
    );
  }

  const draft = ProductDraftSchema.safeParse(named);

  if (!draft.success) {
    throw new RefusalError(z.prettifyError(draft.error));
  }

  if (draft.data.description === UNNAMED_PRODUCT_DESCRIPTION) {
    throw new RefusalError("Describe what the product is, in a line of your own.");
  }

  const product = patchProduct(productId, draft.data);

  for (const e of listEmployees()) {
    saveEmployee(e);
  }

  return product;
};

/** One project per product: two on one would each count its visitors, and each deploy replace the other's site. */
export const setProductVercel = (productId: string, vercel: VercelBinding | null) => {
  const holder =
    vercel &&
    current().products.find((p) => p.id !== productId && p.vercel?.projectId === vercel.projectId);

  if (vercel && holder) {
    throw new RefusalError(
      `${holder.name} is already bound to the Vercel project ${vercel.projectName}; pick another project, or disconnect ${holder.name} from it first.`,
    );
  }

  return patchProduct(productId, { vercel });
};

/** Real numbers per product, from the pulse. */
export const setProductMetrics = (productId: string, snapshot: MetricsSnapshot) => {
  const product = getProduct(productId);
  const patch = product ? metricsPatch(product, snapshot) : {};

  if (Object.keys(patch).length > 0) {
    patchProduct(productId, patch);
  }
};

export const listListings = () => [...current().listings] satisfies Listing[];

/** Listing ids are unique across the company's products (`newListingId`). */
export const getListing = (id: string) => current().listings.find((l) => l.id === id) ?? null;

/**
 * A new listing's id: its name's slug, free among every product's listings, skipped ones on disk
 * and those still being made. Held until `releaseListingId`, once the listing is kept or never made.
 */
export const newListingId = (name: string) => {
  const { listings, pendingListings } = current();

  const id = uniqueSlug(name, [...listings.map((l) => l.id), ...pendingListings], (slug) =>
    existsSync(listingFile(slug)),
  );

  pendingListings.add(id);

  return id;
};

export const releaseListingId = (id: string) => {
  maybeCurrent()?.pendingListings.delete(id);
};

const saveListing = (listing: Listing) => {
  writeJsonFile(listingFile(listing.id), listing);
};

/**
 * A listing Stripe already sells through its link, so the cache keeps it even when the save
 * throws, and even when its product retired while Stripe made it: money may come through that
 * link either way, until the sweep switches it off.
 */
export const recordListing = (listing: Listing) => {
  requireMadeProduct(listing.productId);
  const { listings } = current();

  if (listings.some((l) => l.id === listing.id)) {
    throw new Error(`a listing ${listing.id} is already kept`);
  }

  listings.push(listing);
  saveListing(listing);
};

export const listChargeLinks = () => [...current().links] satisfies ChargeLink[];

export const getChargeLink = (id: string) => current().links.find((l) => l.id === id) ?? null;

const saveChargeLink = (link: ChargeLink) => {
  writeJsonFile(linkFile(link.id), link);
};

/**
 * A create_payment_link link Stripe already sells through, so the cache keeps it even when the
 * save throws, and even when its product retired while Stripe made it: the sweep must still find
 * it to switch it off.
 */
export const recordChargeLink = (link: ChargeLink) => {
  requireMadeProduct(link.productId);
  const { links } = current();

  if (links.some((l) => l.id === link.id)) {
    throw new Error(`a payment link ${link.id} is already kept`);
  }

  links.push(link);
  saveChargeLink(link);
};

/** Every payment link the company made, a listing's and create_payment_link's alike. */
export const paymentLinks = () => {
  const { links, listings } = current();

  return [
    ...listings.map(
      (listing) =>
        ({
          kind: "print",
          link: {
            ...listing.paymentLink,
            livemode: listing.livemode,
            name: listing.name,
            productId: listing.productId,
          },
          listing,
        }) satisfies CompanyLink,
    ),
    ...links.map((link) => ({ kind: "charge", link }) satisfies CompanyLink),
  ] satisfies CompanyLink[];
};

/** What retiring a link's product did to it at Stripe. It happened, so the cache keeps it even when the save throws. */
export const setLinkState = (held: CompanyLink, state: LinkState) => {
  const { links, listings } = current();

  switch (held.kind) {
    case "charge": {
      recordIn(links, held.link.id, { state }, saveChargeLink);
      break;
    }

    case "print": {
      const cached = listings.find((l) => l.id === held.listing.id);

      if (cached === undefined) {
        throw new Error(`no listing ${held.listing.id} is kept`);
      }

      recordIn(listings, cached.id, { paymentLink: { ...cached.paymentLink, state } }, saveListing);
      break;
    }

    default: {
      return unreachable(held);
    }
  }
};

export const listOrders = () => [...current().orders] satisfies Order[];

const saveOrder = (order: Order) => {
  writeJsonFile(orderFile(order.id), order);
};

/**
 * A paid checkout, kept before Printful hears of it: a save that throws leaves it unkept, and
 * nothing is sent for it, so a restart always finds what it may already have sent. Only a sale
 * needs its listing: an unreadable order may be one whose listing this save lost.
 */
export const recordOrder = (order: Order) => {
  const { orders } = current();

  if (order.kind === "sale" && getListing(order.listingId)?.productId !== order.productId) {
    throw new Error(`no listing ${order.listingId} of ${order.productId} is kept`);
  }

  if (orders.some((o) => o.id === order.id)) {
    throw new Error(`order ${order.id} is already kept`);
  }

  saveOrder(order);
  orders.push(order);
};

/**
 * What Printful did with a sale. It happened, so the cache keeps it even when the save throws,
 * and the next write carries it.
 */
export const updateSale = (
  id: string,
  patch: Partial<Pick<Sale, "costCents" | "printfulStatus" | "stage">>,
) => {
  const { orders } = current();
  const idx = orders.findIndex((o) => o.id === id);
  const sale = orders[idx];

  if (sale?.kind !== "sale") {
    throw new Error(`no sale ${id} is kept`);
  }

  const next: Sale = { ...sale, ...patch };
  orders[idx] = next;
  saveOrder(next);

  return next;
};

const OrdersCursorSchema = z.object({
  byKey: z.record(z.string(), z.number().int()),
});

export type OrdersCursor = z.infer<typeof OrdersCursorSchema>;

/** Null before the first read. */
export const ordersCursor = () => readJsonFile(ordersCursorFile(), OrdersCursorSchema);

export const setOrdersCursor = (cursor: OrdersCursor) => {
  current();
  writeJsonFile(ordersCursorFile(), OrdersCursorSchema.parse(cursor));
};

/** Where work no bet pays for lands: the product that has waited longest for a ship. */
export const attentionProduct = () => {
  const { products } = current();

  return products.toSorted((a, b) => (a.lastShipAt ?? 0) - (b.lastShipAt ?? 0))[0] ?? null;
};

export const listBets = () => [...current().bets] satisfies Bet[];

export const getBet = (id: string) => maybeCurrent()?.bets.find((bet) => bet.id === id) ?? null;

export const allocationPolicy = () => current().policy;

const patchBet = (id: string, patch: Partial<Bet>) => patchIn(current().bets, id, patch, saveBet);

/**
 * Open a bet, on a product with room for another. A users bet lands on its own
 * path unless it names one; a named path over the whole site or /b, or one
 * another bet holds, is refused, since it would count visitors this bet did not
 * bring.
 */
export const openBet = (
  input: {
    productId: string;
    title: string;
    hypothesis: string;
    target: number;
    budgetUsd: number;
    windowHours: number;
  } & ({ metric: "users"; landingPath: string | null } | { metric: "revenue" }),
) => {
  const active = current();
  const product = active.products.find((p) => p.id === input.productId);

  if (!product) {
    throw new RefusalError(noSuchProduct(input.productId));
  }

  if (!productHasRoom(active.bets, product.id)) {
    throw new RefusalError(
      `${product.name} already carries ${MAX_LIVE_BETS_PER_PRODUCT} live bets; wait for a verdict or kill one first.`,
    );
  }

  const refusal =
    input.metric === "users" && input.landingPath !== null
      ? namedPathRefusal(input.landingPath)
      : null;

  if (refusal !== null) {
    throw new RefusalError(refusal);
  }

  const id = uniqueSlug(
    input.title,
    active.bets.map((b) => b.id),
    heldIn(betsDir()),
  );

  const bet: Bet = {
    budgetUsd: input.budgetUsd,
    claim:
      input.metric === "users"
        ? { landingPath: input.landingPath ?? defaultLandingPath(id), metric: "users" }
        : { metric: "revenue" },
    createdAt: Date.now(),
    hypothesis: input.hypothesis.trim(),
    id,
    productId: product.id,
    readAt: null,
    reading: null,
    spentUsd: 0,
    state: { kind: "open" },
    target: input.target,
    title: input.title.trim(),
    windowHours: input.windowHours,
  };

  const rival = active.bets.find((b) => holdsItsPath(b) && claimsCollide(b, bet));

  if (rival?.claim.metric === "users") {
    const holds = isClosed(rival)
      ? "is closed, but its links still send visitors"
      : "already counts visitors";

    throw new RefusalError(
      `"${rival.title}" (${rival.id}) ${holds} under ${rival.claim.landingPath} on ${product.name}; a bet landing there too could not be told apart from it. Leave landingPath out to get a path of its own.`,
    );
  }

  saveBet(bet);
  active.bets.push(bet);

  return bet;
};

/**
 * What the pulse read for a live bet at `at`; a null keeps the last reading
 * through a provider failure. A quiet bet is not rewritten every pulse: the
 * time is stamped when the reading moves, and by the first read after a
 * measuring bet's window closed, which is the one the evaluator waits for.
 */
export const setBetReading = (betId: string, reading: number | null, at: number) => {
  const bet = getBet(betId);

  if (!bet || isClosed(bet) || reading === null) {
    return;
  }

  const { state, readAt } = bet;

  const firstSinceClose =
    state.kind === "measuring" && at >= state.until && (readAt === null || readAt < state.until);

  if (reading !== bet.reading || firstSinceClose) {
    patchBet(betId, { readAt: at, reading });
  }
};

export const recordBetSpend = (betId: string, costUsd: number) => {
  const bet = getBet(betId);

  if (bet) {
    recordIn(current().bets, betId, { spentUsd: addSpend(bet.spentUsd, costUsd) }, saveBet);
  }
};

/** Runs queued or running per bet: each will bill it, and none has yet. */
export const runsInFlight = () => {
  const counts = new Map<string, number>();

  for (const t of current().tasks) {
    if (t.betId !== null && (t.state.kind === "queued" || t.state.kind === "running")) {
      counts.set(t.betId, (counts.get(t.betId) ?? 0) + 1);
    }
  }

  return counts;
};

const dropTask = (taskId: string, reason: string, now: number) => {
  shelveClosed(
    patchIn(current().tasks, taskId, entering({ kind: "dropped", reason }, now), saveTask),
  );
};

const dropWork = (match: (t: Task) => boolean, reason: string, now: number) => {
  for (const t of current().tasks.filter(match)) {
    const { kind } = t.state;

    if (kind === "todo" || kind === "queued" || kind === "blocked" || kind === "dead") {
      try {
        dropTask(t.id, reason, now);
      } catch (error) {
        report(`drop task ${t.id}`, error);
      }
    }
  }
};

const BET_KILLED = "bet killed";

type Stop = "measuring" | "closed" | "retired";

const STOP_REASON = {
  closed: "bet closed",
  measuring: "bet is measuring",
  retired: "product retired",
} satisfies Record<Stop, string>;

const stopOf = (t: Task) => {
  const bet = t.betId === null ? null : getBet(t.betId);

  if (bet && bet.state.kind !== "open") {
    return (bet.state.kind === "measuring" ? "measuring" : "closed") satisfies Stop | null;
  }

  return (
    t.productId !== null && isRetiredProduct(t.productId) ? "retired" : null
  ) satisfies Stop | null;
};

const retune = (active: ActiveCompany) => {
  const next = dream(active.policy, active.bets);

  if (next !== active.policy) {
    writeJsonFile(policyFile(), next);
    active.policy = next;
  }
};

const keptWhileMeasuring = (t: Task) =>
  t.state.kind === "blocked" || (t.answers !== null && t.state.kind !== "dead");

/** The work is shipped: stop spending and let the number answer. */
export const measureBet = (betId: string, now: number) => {
  const bet = getBet(betId);

  if (!bet || bet.state.kind !== "open") {
    throw new RefusalError(`no open bet "${betId}"`);
  }

  const measuring = patchBet(betId, { state: { kind: "measuring", until: windowEnd(bet, now) } });
  dropWork((t) => t.betId === betId && !keptWhileMeasuring(t), STOP_REASON.measuring, now);

  return measuring;
};

const closeAsKilled = (bet: Bet, reason: string, now: number) =>
  patchBet(bet.id, { state: { closedAt: now, kind: "killed", moved: bet.reading, reason } });

/** Someone gives up on a bet before its window does. */
export const killBet = (betId: string, reason: string, now: number) => {
  const bet = getBet(betId);

  if (!bet || isClosed(bet)) {
    throw new RefusalError(`no live bet "${betId}"`);
  }

  const killed = closeAsKilled(bet, reason, now);
  dropWork((t) => t.betId === betId, BET_KILLED, now);
  retune(current());

  return killed;
};

const UNSETTLED = "spent out, and the lead's settle run neither measured nor killed it";

/**
 * A settle run ended done with its bet still open: the lead skipped the call, and briefing them
 * again would bill the bet another run on every tick. No window ran, so it closes unmeasured and
 * nothing learns from it. Null when the bet already left open.
 */
export const closeUnsettledBet = (betId: string, now: number) => {
  const bet = getBet(betId);

  if (bet?.state.kind !== "open") {
    return null;
  }

  const closed = patchBet(betId, {
    state: { closedAt: now, kind: "killed", moved: null, reason: UNSETTLED },
  });

  dropWork((t) => t.betId === betId, STOP_REASON.closed, now);

  return closed;
};

/**
 * Judge every live bet against the real numbers (see `judge` for `pulsingSince`); returns the ones
 * whose state changed. A verdict the save refuses is reported and leaves that bet as the disk has
 * it, to be judged again on the next tick, without holding back the others'.
 */
export const judgeBets = (now: number, pulsingSince: number | null) => {
  const active = current();
  const changed: Bet[] = [];

  for (const bet of active.bets) {
    const state = judge(bet, now, pulsingSince);

    if (state === bet.state) {
      continue;
    }

    try {
      changed.push(patchBet(bet.id, { state }));
    } catch (error) {
      report(`judge bet ${bet.id}`, error);
    }
  }

  const closed = new Set(changed.flatMap((b) => (isClosed(b) ? [b.id] : [])));

  if (closed.size > 0) {
    dropWork((t) => t.betId !== null && closed.has(t.betId), STOP_REASON.closed, now);

    try {
      retune(active);
    } catch (error) {
      report("retune policy", error);
    }
  }

  return changed;
};

const RECENT_SHIPS = 6;
const RecentShipsSchema = z.array(z.string());

export const recentShips = () => current().recentShips;

export const recordShip = (productId: string | null, summary: string) => {
  const active = current();
  recordCompany({ ships: active.company.ships + 1 });
  const product = productId === null ? null : getProduct(productId);

  if (product) {
    recordIn(
      active.products,
      product.id,
      { lastShipAt: Date.now(), ships: product.ships + 1 },
      saveProduct,
    );
  }

  const ships = [...active.recentShips, summary].slice(-RECENT_SHIPS);

  try {
    writeJsonFile(recentShipsFile(), ships);
  } finally {
    active.recentShips = ships;
  }
};

export const postTeamMessage = (from: Speaker, text: string) => {
  const active = current();

  const msg: Omit<TeamMessage, "id"> = {
    createdAt: Date.now(),
    from,
    text,
  };

  const ring = active.chat;
  const stored: TeamMessage = { ...msg, id: nextId("nextTeamMessageId") };
  ring.push(stored);

  if (ring.length > TEAM_CHAT_RING) {
    ring.splice(0, ring.length - TEAM_CHAT_RING);
  }

  appendJsonl(chatFile(), msg);

  return stored;
};

export const recentTeamMessages = (limit = 20) => current().chat.slice(-limit);

interface NewTask {
  productId?: string | null;
  betId?: string | null;
  title: string;
  description?: string | null;
  priority?: TaskPriority;
  assigneeId?: string | null;
}

const addTask = (
  t: NewTask,
  provenance: TaskProvenance,
  state: TaskIn<"todo" | "blocked">["state"],
  answers: string | null = null,
) => {
  const { tasks: list } = current();
  const now = Date.now();

  const id = uniqueSlug(
    t.title,
    list.map((x) => x.id),
    heldIn(tasksDir(), shippedDir()),
  );

  const task: Task = {
    answers,
    assigneeId: t.assigneeId ?? null,
    attempts: 0,
    betId: t.betId ?? null,
    completedAt: null,
    createdAt: now,
    description: t.description ?? null,
    id,
    priority: t.priority ?? "medium",
    productId: t.productId ?? null,
    title: t.title,
    ...provenance,
    ...entering(state, now),
  };

  saveTask(task);
  list.push(task);

  return task;
};

export const createTask = ({ origin, ...brief }: NewTask & { origin: RunOrigin }) =>
  addTask(brief, { origin }, { kind: "todo" });

/** An open task by id. Shipped work is history, not something to act on. */
export const getTask = (id: string) => maybeCurrent()?.tasks.find((task) => task.id === id) ?? null;

/** The company's open queue: everything not yet history, newest first. */
export const listOpenTasks = () => current().tasks.toSorted(newestFirst);

/** Open tasks by assignee and status, newest first. History is the shipping log's. */
export const queryTasks = (query: {
  assigneeId?: string | undefined;
  status?: readonly OpenTaskStatus[] | undefined;
}) => {
  const { assigneeId, status } = query;

  return listOpenTasks()
    .filter((t) => assigneeId === undefined || t.assigneeId === assigneeId)
    .filter((t) => status === undefined || status.some((s) => s === t.state.kind));
};

const SHIP_LINE_CHARS = 1500;

/** Every ship with something to say, newest first: the Products panel's log. */
export const shippingLog = () =>
  listShippedTasks()
    .filter(taskIn("done"))
    .flatMap(({ assigneeId, completedAt, createdAt, id, productId, state, title }) =>
      state.summary
        ? [
            {
              assigneeId,
              completedAt: completedAt ?? createdAt,
              id,
              productId,
              summary: state.summary.slice(0, SHIP_LINE_CHARS),
              title,
            },
          ]
        : [],
    )
    .toSorted((a, b) => b.completedAt - a.completedAt);

export const openTasksFor = (employeeId: string) =>
  (maybeCurrent()?.tasks.filter((task) => task.assigneeId === employeeId) ?? []) satisfies Task[];

/**
 * The employee's latest proposal to end done, unless one they were asked for since is still
 * open: what came of the last time they were asked for the next bet.
 */
export const lastProposalDone = (employeeId: string) => {
  const { lastProposal: last, tasks } = current();

  if (last?.employeeId !== employeeId) {
    return null;
  }

  const askedSince = tasks.some(
    (t) => t.assigneeId === employeeId && t.origin === "propose" && t.createdAt > last.briefedAt,
  );

  return askedSince ? null : last;
};

const TASK_PRIORITY_ORDER = { high: 0, low: 2, medium: 1 } satisfies Record<TaskPriority, number>;

/** Queued tasks eligible to start now (a backoff retry waits for nextAttemptAt). */
export const listQueuedTasks = () => {
  const now = Date.now();

  const out = (maybeCurrent()?.tasks ?? []).filter((task) => {
    const { state } = task;

    return state.kind === "queued" && (state.nextAttemptAt === null || state.nextAttemptAt <= now);
  });

  return out.toSorted(
    (a, b) =>
      TASK_PRIORITY_ORDER[a.priority] - TASK_PRIORITY_ORDER[b.priority] ||
      a.createdAt - b.createdAt,
  );
};

const patchTask = (id: string, patch: Partial<Task>) =>
  patchIn(current().tasks, id, patch, saveTask);

const recordTask = (id: string, patch: Partial<Task>) =>
  recordIn(current().tasks, id, patch, saveTask);

/** How a run can leave its task: shipped, or waiting on the founder. Only an answer supersedes one. */
type SettledByRun = Extract<TaskState, { kind: "done" | "blocked" }>;

const LAST_SHIP_CHARS = 500;

const noteShip = (t: Task) => {
  if (t.state.kind !== "done" || !t.state.summary || !t.assigneeId || !getEmployee(t.assigneeId)) {
    return;
  }

  const lastShip = {
    summary: t.state.summary.slice(0, LAST_SHIP_CHARS),
    taskId: t.id,
    title: t.title,
  };

  recordIn(current().employees, t.assigneeId, { lastShip }, saveRunState);
};

const noteProposalDone = (t: Task, endedAt: number) => {
  if (t.origin !== "propose" || t.assigneeId === null) {
    return;
  }

  const last: ProposalEnd = { briefedAt: t.createdAt, employeeId: t.assigneeId, endedAt };
  current().lastProposal = last;

  try {
    writeJsonFile(lastProposalFile(), last);
  } catch (error) {
    report("note the last proposal", error);
  }
};

const close = (
  taskId: string,
  state: SettledByRun | Extract<TaskState, { kind: "superseded" }>,
) => {
  const now = Date.now();
  const t = recordTask(taskId, entering(state, now));

  if (state.kind === "done") {
    noteProposalDone(t, now);
  }

  if (isHistory(t) && shelveClosed(t)) {
    noteShip(t);
  }
};

const heldBy = (t: Task | null, runId: string) =>
  t && t.state.kind === "running" && t.state.runId === runId ? t : null;

/**
 * Null on a claim conflict or for anyone off the roster; reviving a dead task resets its retry
 * count. Refused for work whose bet or product stopped taking it, but for the founder's step on
 * a measuring bet: a dead letter there is no such step.
 */
export const claimTask = (taskId: string, employeeId: string) => {
  const t = getTask(taskId);

  if (!t || !getEmployee(employeeId)) {
    return null;
  }

  const { kind } = t.state;

  const claimable =
    t.origin !== "order" && (kind === "todo" || kind === "blocked" || kind === "dead");

  if (!claimable || (t.assigneeId !== null && t.assigneeId !== employeeId)) {
    return null;
  }

  const stop = stopOf(t);

  if (stop !== null && (stop !== "measuring" || kind === "dead")) {
    throw new RefusalError(
      `"${t.title}" won't run again: its ${STOP_REASON[stop]}, so a run would only bill what takes no more work. The lead can delegate it again under a live bet.`,
    );
  }

  const patch: Partial<Task> = {
    assigneeId: employeeId,
    state: { kind: "queued", lastError: null, nextAttemptAt: null },
  };

  if (kind === "dead") {
    patch.attempts = 0;
  }

  return patchTask(taskId, patch);
};

/**
 * Acquire execution lock: queued -> running, stamp runId. Null if lost race, backing off, waiting
 * on a product boot could not read, or dropped as work its bet or product no longer takes.
 */
export const lockTaskForRun = (taskId: string, runId: string) => {
  const t = getTask(taskId);

  if (!t || t.state.kind !== "queued") {
    return null;
  }

  if (t.state.nextAttemptAt !== null && t.state.nextAttemptAt > Date.now()) {
    return null;
  }

  if (t.productId !== null && getProduct(t.productId) === null && !isRetiredProduct(t.productId)) {
    return null;
  }

  const stop = stopOf(t);

  if (stop !== null && stop !== "measuring") {
    dropTask(taskId, STOP_REASON[stop], Date.now());

    return null;
  }

  return patchTask(taskId, entering({ kind: "running", runId }, Date.now()));
};

interface Dropped {
  kind: "dropped";
}

const droppedWhenStopped = (t: Task, attempts: number) => {
  const stop = stopOf(t);

  if (stop === null) {
    return null;
  }

  shelveClosed(
    recordTask(t.id, {
      attempts,
      ...entering({ kind: "dropped", reason: STOP_REASON[stop] }, Date.now()),
    }),
  );

  return { kind: "dropped" } satisfies Dropped | null;
};

/**
 * The run settled: the task is done, or waits on the founder. Only the owning run may; null
 * when it no longer holds the lock. An ask on a closed bet or a retired product is dropped: an
 * answer would only bill what takes no more work. One on a measuring bet stays, since that step
 * may be what moves the number.
 */
export const settleTask = (taskId: string, runId: string, state: SettledByRun) => {
  const t = heldBy(getTask(taskId), runId);

  if (!t) {
    return null;
  }

  const stop = state.kind === "blocked" ? stopOf(t) : null;
  const dropped = stop !== null && stop !== "measuring" ? droppedWhenStopped(t, t.attempts) : null;

  if (dropped) {
    return dropped;
  }

  close(taskId, state);

  return state;
};

const failed = (t: Task, lastError: string) => {
  const now = Date.now();
  const verdict = afterFailure(t.attempts, now);

  const task: Task =
    verdict.kind === "dead"
      ? { ...t, attempts: verdict.attempts, ...entering({ kind: "dead", lastError }, now) }
      : {
          ...t,
          attempts: verdict.attempts,
          state: { kind: "queued", lastError, nextAttemptAt: verdict.retryAt },
        };

  return { task, verdict };
};

/** A run failed: the task takes its next verdict. Only the owning run may; null when it no longer holds the lock. */
export const failTask = (taskId: string, runId: string, error: string) => {
  const t = heldBy(getTask(taskId), runId);

  if (!t) {
    return null;
  }

  const next = failed(t, error);
  const dropped = droppedWhenStopped(t, next.verdict.attempts);

  if (dropped) {
    return dropped;
  }

  recordTask(taskId, next.task);

  return next.verdict;
};

/**
 * A run parked through no fault of the task — a usage limit, the app quitting: back on
 * the queue from `until`, no attempt burned. Only the owning run may; null when it no
 * longer holds the lock. One carrying the founder's answer on a measuring bet stays too,
 * since that step may be what moves the number.
 */
export const parkTask = (taskId: string, runId: string, until: number, lastError: string) => {
  const t = heldBy(getTask(taskId), runId);

  if (!t) {
    return null;
  }

  const carriesAnswer = t.answers !== null && stopOf(t) === "measuring";
  const dropped = carriesAnswer ? null : droppedWhenStopped(t, t.attempts);

  if (dropped) {
    return dropped;
  }

  recordTask(taskId, { state: { kind: "queued", lastError, nextAttemptAt: until } });

  return { kind: "parked" } satisfies { kind: "parked" } | Dropped | null;
};

/**
 * Hand the answer to a continuation on the same employee and session, then
 * shelve the ask as superseded by it. In that order: a crash between the two
 * writes leaves an ask to answer again, never an answer nobody carries.
 */
export const resolveBlockedWithAnswer = (taskId: string, answer: string) => {
  const t = getTask(taskId);

  if (!t || t.origin === "order" || t.state.kind !== "blocked" || !t.assigneeId) {
    return null;
  }

  const next = addTask(
    {
      betId: t.betId,
      productId: t.productId,
      ...continuationBrief(t, t.state.ask, answer),
      assigneeId: t.assigneeId,
      priority: "high",
    },
    { origin: t.origin },
    { kind: "todo" },
    taskId,
  );

  close(taskId, { by: next.id, kind: "superseded" });

  return next;
};

/**
 * Main's card to the founder about an order, in the Inbox beside the team's asks. Null when one
 * about the same subject still waits, however it is titled, so a pump that finds the same
 * trouble again raises no second.
 */
export const raiseOrderCard = (subject: OrderCardSubject, title: string, ask: ActionAsk) => {
  const waiting = current().tasks.some(
    (t) =>
      t.origin === "order" && t.state.kind === "blocked" && isDeepStrictEqual(t.subject, subject),
  );

  return waiting
    ? null
    : addTask(
        { description: null, priority: "high", title },
        { origin: "order", subject },
        { ask, kind: "blocked", summary: null },
      );
};

/** The founder settled an order card: history, which no run carries on. Null for any other task. */
export const closeOrderCard = (taskId: string) => {
  const t = getTask(taskId);

  if (t?.origin !== "order" || t.state.kind !== "blocked") {
    return null;
  }

  const closed: OrderCard = { ...t, ...entering({ kind: "settled" }, Date.now()) };
  shelveClosed(recordTask(taskId, closed));

  return closed;
};

/** The product an employee is on: their latest task's, else the company's first. */
export const productOfEmployee = (employeeId: string) => {
  const emp = getEmployee(employeeId);

  if (!emp) {
    return null;
  }

  const [latest] = openTasksFor(employeeId).toSorted(newestFirst);
  const fromTask = latest?.productId ? getProduct(latest.productId) : null;

  return fromTask ?? maybeCurrent()?.products[0] ?? null;
};

/**
 * Retire a product: its live bets die with it, its waiting work is dropped,
 * and its package moves to retired/ whole, its code with it. The last
 * product cannot go — a company with none would be handed a fresh first product
 * at the next boot. Nor can one a teammate's run is working in: the move would
 * pull the tree out from under it, and a retry would land as company-level
 * work. `by` is the employee retiring it, whose own run is exempt; null is the
 * founder. Its listings, links and orders stay: main switches its links off at Stripe
 * (`switchOffRetiredLinks`), and every paid order still ships. Returns the bets it took down.
 */
export const killProduct = (productId: string, reason: string, by: string | null) => {
  const product = requireProduct(productId);
  const active = current();

  if (active.products.length === 1) {
    throw new RefusalError(
      `${product.name} is the only product — start its successor with create_product first.`,
    );
  }

  const busy = active.tasks.find(
    (t) => t.productId === productId && t.state.kind === "running" && t.assigneeId !== by,
  );

  if (busy) {
    const runner = busy.assigneeId === null ? null : getEmployee(busy.assigneeId);
    throw new RefusalError(
      `${runner?.name ?? "A teammate"} is mid-run on ${product.name} — kill its bets so no new work lands there, then retire it once they're idle.`,
    );
  }

  moveDir(path.join(productsDir(), productId), archiveTo(retiredDir(), productId));
  const now = Date.now();

  const killed = active.bets
    .filter((b) => b.productId === productId && !isClosed(b))
    .map((bet) => closeAsKilled(bet, `product retired: ${reason}`, now));

  if (killed.length > 0) {
    retune(active);
  }

  dropWork((t) => t.productId === productId, STOP_REASON.retired, now);
  active.products.splice(active.products.indexOf(product), 1);

  for (const e of active.employees) {
    saveEmployee(e, { onlyIfChanged: true });
  }

  return killed;
};

/** Publish a complete company with one directory rename; boot ignores staging directories. */
export const foundCompany = (input: {
  name: string;
  mission: string | null;
  businessType: BusinessTypeId;
  founderName: string;
  founderSpriteSeed: string;
  budget: Budget;
  hires: readonly FoundingHire[];
}) => {
  if (c().active) {
    throw new RefusalError("a company is already active");
  }

  if (existsSync(companyDir())) {
    throw new RefusalError("an existing company save must be loaded or repaired before founding");
  }

  const co: Company = {
    autopilot: true,
    budget: input.budget,
    businessType: input.businessType,
    createdAt: Date.now(),
    founderName: input.founderName,
    founderSpriteSeed: input.founderSpriteSeed,
    id: slugify(input.name),
    leaderId: null,
    maxAgents: DEFAULT_MAX_AGENTS,
    mission: input.mission,
    name: input.name,
    revenueUsd: null,
    ships: 0,
    spentUsd: 0,
    standingSignOffs: [],
    users: null,
    workspaceDir: sharedDir(),
  };

  const active = emptyCompany(co);
  active.shipped = [];

  if (input.hires.length > co.maxAgents) {
    throw new RefusalError(`the office is at its ${co.maxAgents}-seat cap`);
  }

  active.products.push(firstProduct(co));

  for (const [deskIndex, hire] of input.hires.entries()) {
    const employeeId = uniqueSlug(
      hire.name,
      active.employees.map((employee) => employee.id),
    );

    active.employees.push(employeeRecord({ deskIndex, ...hire }, employeeId));
  }

  co.leaderId = leadOf(active.employees);

  for (const routine of defaultRoutines(input.businessType)) {
    const routineId = uniqueSlug(
      routine.name,
      active.routines.map((existing) => existing.id),
    );

    active.routines.push(routineRecord(routine, routineId));
  }

  const staging = mkdtempSync(path.join(rootDir(), ".founding-"));
  const staged = (file: string) => path.join(staging, path.relative(companyDir(), file));

  const stage = (file: string, text: string) => {
    atomicWrite(staged(file), text, { durable: true });
  };

  try {
    mkdirSync(staged(sharedDir()), { recursive: true });
    mkdirSync(staged(tasksDir()), { recursive: true });
    mkdirSync(staged(agentsDir()), { recursive: true });

    for (const product of active.products) {
      mkdirSync(staged(product.workspaceDir), { recursive: true });
      stage(productFile(product.id), serializeDoc(productToDoc(product)));
    }

    for (const employee of active.employees) {
      mkdirSync(staged(employeeMemoryDir(employee.id)), { recursive: true });
      stage(employeeFile(employee.id), serializeDoc(employeeToDoc(employee, co, active.products)));
    }

    for (const routine of active.routines) {
      stage(routineFile(routine.id), serializeDoc(routineToDoc(routine)));
    }

    stage(companyFile(), serializeDoc(companyToDoc(co)));
    moveDir(staging, companyDir());
  } catch (error) {
    rmSync(staging, { force: true, recursive: true });
    throw error;
  }

  c().active = active;

  return co;
};

const readCompany = () => {
  if (!existsSync(companyDir())) {
    return null;
  }

  try {
    return docToCompany(parseDoc(readFileSync(companyFile(), "utf-8")));
  } catch (error) {
    skip("company", companyFile(), error);

    return null;
  }
};

const recoverInterrupted = (task: Task, now: number) => {
  const stop = stopOf(task);
  const carriesAnswer = task.answers !== null && stop === "measuring";

  if (stop !== null && !carriesAnswer) {
    return {
      ...task,
      ...entering({ kind: "dropped", reason: STOP_REASON[stop] }, now),
    } satisfies Task;
  }

  return failed(task, "Interrupted by app restart").task;
};

const shelveLoadedHistory = (active: ActiveCompany, tasks: Task[]) => {
  for (const task of tasks.filter(isHistory)) {
    try {
      shelve(task);
      active.shipped?.push(task);
    } catch (error) {
      skip("task", taskFile(task.id), error);
    }
  }

  return tasks.filter((task) => !isHistory(task));
};

const relockLost = (doc: FrontmatterDoc) =>
  (doc.metadata.status === "running" && doc.metadata.runId === undefined
    ? { ...doc, metadata: { ...doc.metadata, lastError: "run lock lost", status: "queued" } }
    : doc) satisfies FrontmatterDoc;

const isUnowned = (task: Task) =>
  task.assigneeId === null && (task.state.kind === "queued" || task.state.kind === "running");

const recoveredAtBoot = (task: Task, now: number) => {
  if (isUnowned(task)) {
    return { ...task, state: { kind: "todo" } } satisfies Task | null;
  }

  return task.state.kind === "running" ? recoverInterrupted(task, now) : null;
};

const recoverInterruptedRuns = (active: ActiveCompany) => {
  const now = Date.now();

  for (const [i, task] of active.tasks.entries()) {
    const recovered = recoveredAtBoot(task, now);

    if (recovered) {
      active.tasks[i] = recovered;
      saveTask(recovered);
    }
  }

  active.tasks = shelveLoadedHistory(active, active.tasks);
};

const loadActiveCompany = (company: Company) => {
  const active = emptyCompany(company);
  active.employees = loadPackages("employee", agentsDir(), employeeFile, docToEmployee)
    .map(withRunState)
    .toSorted(byAge);
  active.bets = loadPackages("bet", betsDir(), betFile, docToBet).toSorted(byAge);

  const tasks = loadPackages("task", tasksDir(), taskFile, (doc) =>
    docToTask(relockLost(doc)),
  ).toSorted(byAge);

  active.tasks = shelveLoadedHistory(active, tasks);
  active.products = loadPackages("product", productsDir(), productFile, docToProduct).toSorted(
    byAge,
  );
  active.listings = loadRecords("listing", listingsDir(), ListingSchema);
  active.links = loadRecords("link", linksDir(), ChargeLinkSchema);
  active.orders = loadRecords("order", ordersDir(), OrderSchema);
  active.policy = readJsonFile(policyFile(), PolicyParamsSchema) ?? DEFAULT_POLICY;
  active.grants = readGrants();
  active.routines = loadPackages("routine", routinesDir(), routineFile, docToRoutine);
  loadRecentChat(active);
  active.sinceLastLook = readJsonFile(sinceLastLookFile(), DigestSchema);
  active.recentShips = readJsonFile(recentShipsFile(), RecentShipsSchema) ?? [];
  active.lastProposal = readJsonFile(lastProposalFile(), ProposalEndSchema);

  return active;
};

const lacksProduct = (active: ActiveCompany) =>
  active.products.length === 0 && !holdsPackage(productsDir(), productFile);

const electMissingLead = (active: ActiveCompany) => {
  const { company, employees } = active;
  const { leaderId } = company;

  if (
    employees.length === 0 ||
    employees.some((e) => e.id === leaderId) ||
    (leaderId !== null && heldIn(agentsDir())(leaderId))
  ) {
    return false;
  }

  active.company = { ...company, leaderId: leadOf(employees) };

  return true;
};

const ensureFirstProduct = (active: ActiveCompany) => {
  if (lacksProduct(active)) {
    const first = firstProduct(active.company);
    mkdirSync(first.workspaceDir, { recursive: true });
    active.products.push(first);
    saveProduct(first);
  }
};

const releaseOrphanedTasks = (active: ActiveCompany) => {
  const roster = new Set(active.employees.map((e) => e.id));
  const unread = heldIn(agentsDir());

  const leavers = new Set(
    active.tasks.flatMap((t) =>
      t.assigneeId === null || roster.has(t.assigneeId) || unread(t.assigneeId)
        ? []
        : [t.assigneeId],
    ),
  );

  for (const leaver of leavers) {
    handOver(active, leaver, leaver);
  }
};

export const initStore = () => {
  ensureAppDirs();
  resetLoadReport();
  cache = { active: null, nextActivityId: 1, nextTeamMessageId: 1 };
  const company = readCompany();

  if (!company) {
    return loadReport();
  }

  try {
    const active = loadActiveCompany(company);
    cache.active = active;
    recoverInterruptedRuns(active);
    ensureFirstProduct(active);
    dropEndedGrants(active);
    mkdirSync(company.workspaceDir, { recursive: true });

    if (electMissingLead(active)) {
      saveCompany(active.company);
    }

    releaseOrphanedTasks(active);

    for (const employee of active.employees) {
      try {
        saveEmployee(employee, { onlyIfChanged: true });
      } catch (error) {
        skip("employee", employeeFile(employee.id), error);
      }
    }
  } catch (error) {
    cache.active = null;
    skip("company", companyFile(), error);
  }

  return loadReport();
};

const saveSinceLastLook = (active: ActiveCompany, next: Digest) => {
  active.sinceLastLook = next;

  try {
    writeJsonFile(sinceLastLookFile(), next);
  } catch (error) {
    report("save the digest", error);
  }
};

/** The founder has the office in view as of `at`: what came before is seen, and the count starts over. */
export const markSeen = (at: number) => {
  saveSinceLastLook(current(), emptyDigest(at));
};

export const logActivity = (row: PersistedActivity, persist: boolean) => {
  const entry: ActivityEvent = { ...row, id: nextId("nextActivityId") };
  const { active } = c();

  if (!persist || !active) {
    return entry;
  }

  appendJsonl(activityFile(), row);
  const folded = active.sinceLastLook && foldDigest(active.sinceLastLook, row);

  if (folded) {
    saveSinceLastLook(active, folded);
  }

  return entry;
};

/** The digest, and the look itself: reading it starts the next one. Null before a first look. */
export const takeDigest = () => {
  const since = current().sinceLastLook;
  markSeen(Date.now());

  return since;
};
