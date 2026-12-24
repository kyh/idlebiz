import { oc, type } from "@orpc/contract";
import type { StripeKeyStatus } from "@repo/domain/integrations";
import type { Done } from "./done.ts";

export const stripeContract = {
  keyStatus: oc.output(type<StripeKeyStatus>()),
  removeKey: oc.output(type<Done>()),
};
