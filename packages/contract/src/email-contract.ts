import { oc, type } from "@orpc/contract";
import { z } from "zod";
import type { EmailStatus } from "@repo/domain/integrations";
import type { Done } from "./done.ts";

/** What the company's email setup takes from the founder: who it sends as, where customers write, and the Resend key. */
export const emailSetupInput = z.object({
  from: z
    .string()
    .trim()
    .max(200)
    .regex(
      /^(?:[^<>@\p{Cc}]{1,80} <[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)$/u,
      "a sender is an address, or a name then the address in <>",
    ),
  inbox: z.email().max(200).nullable(),
  key: z.string().trim().min(1),
});

export const emailContract = {
  remove: oc.output(type<Done>()),
  save: oc.input(emailSetupInput).output(type<Done>()),
  status: oc.output(type<EmailStatus>()),
};
