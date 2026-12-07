import { oc, type } from "@orpc/contract";
import { z } from "zod";
import type { NeonKeyStatus } from "@repo/domain/integrations";
import type { Done } from "./done.ts";

export const neonContract = {
  keyStatus: oc.output(type<NeonKeyStatus>()),
  removeKey: oc.output(type<Done>()),
  saveKey: oc.input(z.object({ key: z.string().trim().min(1) })).output(type<Done>()),
};
