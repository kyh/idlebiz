import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { implement } from "@orpc/server";
import { RPCHandler } from "@orpc/server/node";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { contract } from "@repo/contract/contract";
import { RPC_PREFIX } from "@repo/contract/routes";
import type { ActivityEvent } from "@repo/domain/activity";
import { broadcast, pageEvents } from "./broadcast.ts";
import { listenLoopback } from "./http.ts";

const router = { events: implement(contract).events.handler(({ signal }) => pageEvents(signal)) };

let server: Server | null = null;

const serve = async () => {
  const handler = new RPCHandler(router);

  const http = createServer((request, response) => {
    void handler.handle(request, response, { context: {}, prefix: RPC_PREFIX });
  });

  server = http;
  const port = await listenLoopback(http, "a test's server");

  return createORPCClient<ContractRouterClient<Pick<typeof contract, "events">>>(
    new RPCLink({ origin: `http://127.0.0.1:${port}`, url: RPC_PREFIX }),
  );
};

afterEach(async () => {
  if (server) {
    const closed = once(server, "close");
    server.closeAllConnections();
    server.close();
    await closed;
    server = null;
  }
});

const ended = (costUsd: number) =>
  ({
    createdAt: 1,
    employeeId: "lead",
    id: 7,
    kind: "run.end",
    payload: { costUsd, outcome: { kind: "done" }, settled: "done", summary: "" },
    runId: "r1",
    taskId: "t1",
  }) satisfies ActivityEvent;

describe("main's events", () => {
  it("reach a page subscribed over the contract, each under its name", async () => {
    const client = await serve();
    const stream = await client.events();
    broadcast("auth", { type: "done" });
    broadcast("activity", ended(0.25));
    const first = await stream.next();
    const second = await stream.next();
    assert.deepEqual(first.value, { data: { type: "done" }, name: "auth" });
    assert.deepEqual(second.value, { data: ended(0.25), name: "activity" });
    await stream.return();
  });

  it("drop and log an event its schema refuses, and the stream goes on", async (t) => {
    const client = await serve();
    const stream = await client.events();
    const logged = t.mock.method(console, "error");

    try {
      broadcast("activity", ended(Number.NaN));
      broadcast("activity", ended(0.5));
      const heard = await stream.next();
      assert.deepEqual(heard.value, { data: ended(0.5), name: "activity" });
      assert.ok(
        logged.mock.calls.some(
          ({ arguments: [label, detail] }) =>
            label === "[page event activity]" && detail instanceof Error,
        ),
      );
    } finally {
      logged.mock.restore();
    }

    await stream.return();
  });
});
