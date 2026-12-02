import { createServer } from "node:net";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { z } from "zod";
import { listening } from "./listening.ts";

const servers: ReturnType<typeof createServer>[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

const onLoopback = async (what: string) => {
  const server = createServer();
  servers.push(server);
  await listening(server, what, () => {
    server.listen(0, "127.0.0.1");
  });

  return { port: z.object({ port: z.number() }).parse(server.address()).port, server };
};

describe("listening", () => {
  it("rejects with the error that stops the listen", async () => {
    const { port } = await onLoopback("the holder");
    const second = createServer();
    await assert.rejects(
      listening(second, "the second", () => {
        second.listen(port, "127.0.0.1");
      }),
      /EADDRINUSE/u,
    );
  });

  it("reports an error past the listen rather than throw it", async (t) => {
    const logged = t.mock.method(console, "error");
    const { server } = await onLoopback("the test's server");
    server.emit("error", new Error("accept failed"));
    server.emit("error", new Error("accept failed again"));
    assert.equal(logged.mock.callCount(), 2);
    const last = logged.mock.calls.at(-1);
    assert.equal(last?.arguments[0], "[the test's server]");
    assert.ok(last?.arguments[1] instanceof Error);
    logged.mock.restore();
  });
});
