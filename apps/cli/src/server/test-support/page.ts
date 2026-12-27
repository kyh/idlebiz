import { after, before, beforeEach } from "node:test";
import { RPCHandler } from "@orpc/server/node";
import { RPC_PREFIX } from "@repo/contract/routes";
import { openFounderDoor } from "../page/founder-door.ts";
import type { createPageRouter } from "../page/router.ts";
import { startPageServer } from "../page/server.ts";
import type { PageServer } from "../page/server.ts";

/** Serves `router` on loopback for this file's tests, its door on the save at `root` open before each. */
export const servePage = (root: string, router: ReturnType<typeof createPageRouter>) => {
  const rpc = new RPCHandler(router);
  let server: PageServer | null = null;

  before(async () => {
    server = await startPageServer({
      handleRpc: async (request, response) => {
        const { matched } = await rpc.handle(request, response, {
          context: {},
          prefix: RPC_PREFIX,
        });

        return matched;
      },
      page: { kind: "dev", origin: "http://127.0.0.1:9" },
    });
  });

  beforeEach(() => {
    if (server === null) {
      throw new Error("no page server");
    }

    openFounderDoor(root, {
      origin: server.origin,
      pid: process.pid,
      token: server.founderToken,
    });
  });

  after(() => server?.stop());
};
