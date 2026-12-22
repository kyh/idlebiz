import { oc, type } from "@orpc/contract";
import { z } from "zod";
import type { ChatOption, Employee } from "@repo/domain/domain";
import type { Done } from "./done.ts";

const directEmployeeInput = z.object({
  employeeId: z.string(),
  instruction: z.string().trim().min(1).max(2000),
});

export const employeesContract = {
  direct: oc.input(directEmployeeInput).output(type<Done>()),
  list: oc.output(type<Employee[]>()),
  /** What the founder can say to an employee, from their open work. */
  options: oc.input(z.object({ employeeId: z.string() })).output(type<ChatOption[]>()),
};
