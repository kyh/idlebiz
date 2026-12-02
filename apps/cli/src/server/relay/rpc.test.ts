import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { createPeer } from "./rpc.ts";
import type { Peer } from "./rpc.ts";

const pair = () => {
  const strays: string[] = [];
  const failures: string[] = [];
  const peers = new Map<"a" | "b", Peer>();

  const a = createPeer({
    failed: (method, reason) => failures.push(`a:${method}: ${reason}`),
    stray: (line) => strays.push(`a:${line}`),
    write: (line) => peers.get("b")?.receive(line),
  });

  const b = createPeer({
    failed: (method, reason) => failures.push(`b:${method}: ${reason}`),
    stray: (line) => strays.push(`b:${line}`),
    write: (line) => peers.get("a")?.receive(line),
  });

  peers.set("a", a);
  peers.set("b", b);

  return { a, b, failures, strays };
};

describe("the relay's JSON-RPC peer", () => {
  it("answers a request in either direction, parsed by the method's own schema", async () => {
    const { a, b } = pair();
    b.handle("double", z.object({ n: z.number() }), ({ n }) => n * 2);
    a.handle("greet", z.string(), (name) => `hello ${name}`);
    assert.equal(await a.request("double", { n: 21 }, z.number()), 42);
    assert.equal(await b.request("greet", "founder", z.string()), "hello founder");
  });

  it("answers a refusal, never a hang: an unknown method, a bad payload, a handler's throw", async () => {
    const { a, b } = pair();
    b.handle("strict", z.object({ n: z.number() }), () => {
      throw new Error("not today");
    });
    await assert.rejects(a.request("missing", null, z.null()), /no method missing/u);
    await assert.rejects(a.request("strict", { n: "1" }, z.null()), /expected number/u);
    await assert.rejects(a.request("strict", { n: 1 }, z.null()), /not today/u);
  });

  it("delivers notifications its listener parses, and hands every other line to stray", () => {
    const { a, b, strays } = pair();
    const heard: boolean[] = [];
    b.on("tray", z.object({ on: z.boolean() }), ({ on }) => heard.push(on));
    a.notify("tray", { on: true });
    a.notify("tray", { on: "yes" });
    a.notify("nobody", null);
    b.receive("not json");
    b.receive(JSON.stringify({ id: 99, jsonrpc: "2.0", result: null }));
    assert.deepEqual(heard, [true]);
    assert.equal(strays.length, 4);
  });

  it("takes an answer with neither a result nor an error as no answer at all", async () => {
    const written: string[] = [];

    const asker = createPeer({
      failed: () => {},
      stray: () => {},
      write: (line) => written.push(line),
    });

    const asked = asker.request("host.copyText", { text: "x" }, z.null());
    asker.receive(JSON.stringify({ id: 1, jsonrpc: "2.0" }));
    await assert.rejects(asked, /neither one result nor one error/u);
    assert.equal(written.length, 1);
  });

  it("says a listener's throw, and keeps reading", () => {
    const { a, b, failures } = pair();
    const heard: string[] = [];
    b.on("tray", z.string(), (on) => {
      if (on === "refused") {
        throw new Error("over budget");
      }

      heard.push(on);
    });
    a.notify("tray", "refused");
    a.notify("tray", "fine");
    assert.deepEqual(failures, ["b:tray: over budget"]);
    assert.deepEqual(heard, ["fine"]);
  });

  it("fails what is in flight, and what is asked after, once the other end is gone", async () => {
    const strays: string[] = [];

    const lonely = createPeer({
      failed: () => {},
      stray: (line) => strays.push(line),
      write: () => {},
    });

    const asked = lonely.request("hello", null, z.null());
    lonely.close("the shell is gone");
    await assert.rejects(asked, /the shell is gone/u);
    await assert.rejects(lonely.request("hello", null, z.null()), /the shell is gone/u);
  });
});
