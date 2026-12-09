import { unreachable } from "@repo/domain/errors";
import { mkdirSync } from "node:fs";
import { moveDir } from "../lib/fs.ts";
import { report } from "../lib/report.ts";
import {
  agentsDir,
  alumniDir,
  employeeAgentDir,
  employeeMemoryDir,
  shippedDir,
  shippedTaskFile,
  productWorkspace,
} from "../paths.ts";
import { loadPackages } from "./load.ts";
import { archiveTo, heldIn, uniqueSlug } from "./slugs.ts";
import { docToTask } from "./task-codec.ts";
import { employeeBody } from "./employee-codec.ts";
import { RefusalError } from "../refusal.ts";
import type { Employee, Product, Task } from "@repo/domain/domain";
import type { RunnerId } from "@repo/domain/runners";
import { entering } from "@repo/domain/domain";
import {
  c,
  current,
  isHistory,
  maybeCurrent,
  recordIn,
  saveEmployee,
  saveRunState,
  saveTask,
  shelveClosed,
} from "./state.ts";
import type { ActiveCompany } from "./state.ts";

export interface FoundingHire {
  name: string;
  role: string;
  title: string;
  persona: string;
  runner: RunnerId;
  spriteSeed: string;
}

type EmployeeInput = FoundingHire & { deskIndex: number };

export const employeeRecord = (input: EmployeeInput, id: string) =>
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

export const newestFirst = (a: Task, b: Task) => b.createdAt - a.createdAt;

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

export const handOver = (active: ActiveCompany, leaverId: string, leaverName: string) => {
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

export const newProduct = (
  id: string,
  named: Pick<Product, "createdAt" | "description" | "name">,
) =>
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
