import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { appendJsonl, atomicWrite, moveDir, readJsonFile, writeJsonFile } from "../lib/fs.ts";
import { report } from "../lib/report.ts";
import {
  rootDir,
  ensureAppDirs,
  companyDir,
  companyFile,
  libraryDir,
  sharedDir,
  activityFile,
  recentShipsFile,
  sinceLastLookFile,
  lastProposalFile,
  quietBetsFile,
  agentsDir,
  employeeFile,
  employeeMemoryDir,
  tasksDir,
  taskFile,
  productsDir,
  productFile,
  linksDir,
  listingsDir,
  ordersDir,
  whopOffersDir,
  betsDir,
  betFile,
  policyFile,
  routinesDir,
  routineFile,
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
  skip,
} from "./load.ts";
import { heldIn, uniqueSlug } from "./slugs.ts";
import { defaultRoutines } from "../prompts/routines.ts";
import { docToBet } from "./bet-codec.ts";
import { docToProduct, productToDoc } from "./product-codec.ts";
import { docToTask } from "./task-codec.ts";
import { companyToDoc, docToCompany } from "./company-codec.ts";
import { docToEmployee, employeeToDoc } from "./employee-codec.ts";
import { docToRoutine, routineToDoc } from "./routine-codec.ts";
import { DEFAULT_POLICY, PolicyParamsSchema } from "@repo/domain/bets";
import { ChargeLinkSchema, ListingSchema } from "../stripe/link-record.ts";
import { WhopOfferSchema } from "../whop/offer-record.ts";
import { OrderSchema } from "../orders/order.ts";
import { RefusalError } from "../refusal.ts";
import { emptyDigest, foldDigest } from "./digest.ts";
import { DigestSchema } from "@repo/domain/digest";
import type { Digest } from "@repo/domain/digest";
import type { Budget, BusinessTypeId, Company, Task } from "@repo/domain/domain";
import { DEFAULT_MAX_AGENTS, entering, leadOf } from "@repo/domain/domain";
import type { ActivityEvent, PersistedActivity } from "@repo/domain/activity";
import { FOUNDER_FILE, founderNoteText } from "@repo/domain/library";
import { employeeRecord, handOver } from "./employees.ts";
import type { FoundingHire } from "./employees.ts";
import {
  ProposalEndSchema,
  QuietBetsSchema,
  c,
  current,
  emptyCompany,
  freshCache,
  isHistory,
  loadRecentChat,
  nextId,
  saveCompany,
  saveEmployee,
  saveProduct,
  saveTask,
  shelve,
  withRunState,
} from "./state.ts";
import type { ActiveCompany } from "./state.ts";
import { firstProduct } from "./products.ts";
import { dropEndedGrants, readGrants, routineRecord } from "./company.ts";
import { STOP_REASON, stopOf } from "./bets.ts";
import { verdictOnFailure } from "./tasks.ts";
import { RecentShipsSchema } from "./team.ts";

/** Publish a complete company with one directory rename; boot ignores staging directories. */
export const foundCompany = (input: {
  name: string;
  mission: string | null;
  businessType: BusinessTypeId;
  founderName: string;
  founderSpriteSeed: string;
  background: string | null;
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

    if (input.background !== null) {
      stage(
        path.join(libraryDir(), FOUNDER_FILE),
        founderNoteText({ text: input.background, title: input.founderName }),
      );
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

const recoverInterrupted = (task: Task, now: number): Task => {
  const stop = stopOf(task);
  const carriesAnswer = task.answers !== null && stop === "measuring";

  if (stop !== null && !carriesAnswer) {
    return {
      ...task,
      ...entering({ kind: "dropped", reason: STOP_REASON[stop] }, now),
    };
  }

  return verdictOnFailure(task, "Interrupted by app restart").task;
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

const relockLost = (doc: FrontmatterDoc): FrontmatterDoc =>
  doc.metadata.status === "running" && doc.metadata.runId === undefined
    ? { ...doc, metadata: { ...doc.metadata, lastError: "run lock lost", status: "queued" } }
    : doc;

const isUnowned = (task: Task) =>
  task.assigneeId === null && (task.state.kind === "queued" || task.state.kind === "running");

const recoveredAtBoot = (task: Task, now: number, carriedBy?: string): Task | null => {
  if (task.state.kind === "blocked" && carriedBy !== undefined) {
    return { ...task, ...entering({ by: carriedBy, kind: "superseded" }, now) };
  }

  if (isUnowned(task)) {
    return { ...task, state: { kind: "todo" } };
  }

  return task.state.kind === "running" ? recoverInterrupted(task, now) : null;
};

const recoverInterruptedRuns = (active: ActiveCompany) => {
  const now = Date.now();
  const carriers = new Map(active.tasks.map((task) => [task.answers, task.id]));

  for (const [i, task] of active.tasks.entries()) {
    const recovered = recoveredAtBoot(task, now, carriers.get(task.id));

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
  active.offers = loadRecords("offer", whopOffersDir(), WhopOfferSchema);
  active.orders = loadRecords("order", ordersDir(), OrderSchema);
  active.policy = readJsonFile(policyFile(), PolicyParamsSchema) ?? DEFAULT_POLICY;
  active.grants = readGrants();
  active.routines = loadPackages("routine", routinesDir(), routineFile, docToRoutine);
  loadRecentChat(active);
  active.sinceLastLook = readJsonFile(sinceLastLookFile(), DigestSchema);
  active.recentShips = readJsonFile(recentShipsFile(), RecentShipsSchema) ?? [];
  active.lastProposal = readJsonFile(lastProposalFile(), ProposalEndSchema);
  active.quietBets = new Map(Object.entries(readJsonFile(quietBetsFile(), QuietBetsSchema) ?? {}));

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
  const fresh = freshCache();
  const company = readCompany();

  if (!company) {
    return loadReport();
  }

  try {
    const active = loadActiveCompany(company);
    fresh.active = active;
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
    fresh.active = null;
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
