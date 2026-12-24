import { oc, type } from "@orpc/contract";
import { z } from "zod";
import type { WhopKeyStatus } from "@repo/domain/integrations";
import type { Done } from "./done.ts";

export const whopContract = {
  keyStatus: oc.output(type<WhopKeyStatus>()),
  removeKey: oc.output(type<Done>()),
  saveKey: oc.input(z.object({ key: z.string().trim().min(1) })).output(type<Done>()),
};
