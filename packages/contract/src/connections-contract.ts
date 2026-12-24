import { oc, type } from "@orpc/contract";
import { z } from "zod";
import { CONNECTED_SERVICES } from "@repo/domain/connections";
import type { Connections } from "@repo/domain/connections";
import type { Done } from "./done.ts";

export const connectionsContract = {
  /** Gives up on the account being connected, or puts away why the last one failed. */
  cancel: oc.output(type<Done>()),
  /** Starts connecting an account; `status` and the `connections` event say how it goes. */
  connect: oc.input(z.object({ service: z.enum(CONNECTED_SERVICES) })).output(type<Done>()),
  status: oc.output(type<Connections>()),
};
