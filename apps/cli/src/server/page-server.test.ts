import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { listenLoopback } from "./lib/http.ts";
import { parseJson } from "@repo/domain/json";
import { RPC_PREFIX } from "@repo/contract/routes";
import { devPageOrigin, pagePorts, startPageServer } from "./page-server.ts";
import type { PageServer, PageSource } from "./page-server.ts";

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

interface Asked {
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

const ask = (port: number, asked: Asked) =>
  // oxlint-disable-next-line promise/avoid-new -- wraps a callback API
  new Promise<Answer>((resolve, reject) => {
    const req = request(
      {
        headers: { host: `127.0.0.1:${port}`, ...asked.headers },
        host: "127.0.0.1",
        method: asked.method ?? "GET",
        path: asked.path,
        port,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          resolve({
            body: Buffer.concat(chunks).toString("utf-8"),
            headers: res.headers,
            status: res.statusCode ?? 0,
          });
        });
      },
    );

    req.on("error", reject);
    req.end(asked.body);
  });

const signIn = async (server: PageServer) => {
  const { pathname, search } = new URL(server.handoff().handoffUrl);
  const answer = await ask(server.port, { path: `${pathname}${search}` });
  const [setCookie] = answer.headers["set-cookie"] ?? [];
  const [pair] = setCookie?.split(";") ?? [];

  if (pair === undefined) {
    throw new Error("the handoff set no cookie");
  }

  return pair;
};

const calls: string[] = [];

const EVENTS = `${RPC_PREFIX}/events`;

const start = (page: PageSource) =>
  startPageServer({
    handleRpc: (incoming, outgoing) => {
      const called = incoming.url ?? "";

      if (called === EVENTS) {
        outgoing.writeHead(200, { "content-type": "text/event-stream" });
        outgoing.write(": open\n\n");

        return Promise.resolve(true);
      }

      if (called !== `${RPC_PREFIX}/company/get`) {
        return Promise.resolve(false);
      }

      calls.push(called);
      outgoing.writeHead(200, { "content-type": "application/json" });
      outgoing.end(JSON.stringify({ json: null }));

      return Promise.resolve(true);
    },
    page,
  });

let dir = "";
let servers: PageServer[] = [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "idlebiz-page-"));
  await mkdir(path.join(dir, "assets"));
  await writeFile(path.join(dir, "index.html"), "<!doctype html><title>office</title>");
  await writeFile(path.join(dir, "assets", "office.js"), "export {};");
  await writeFile(path.join(dir, "notes.txt"), "not the page's");
  calls.length = 0;
  servers = [];
});

afterEach(async () => {
  await Promise.all(servers.map((server) => server.stop()));
  await rm(dir, { force: true, recursive: true });
});

const built = async () => {
  const server = await start({ dir, kind: "built" });
  servers.push(server);

  return server;
};

describe("main's page server", () => {
  it("answers no host but its own on loopback", async () => {
    const server = await built();

    const rebound = await ask(server.port, {
      headers: { host: `evil.example:${server.port}` },
      path: "/assets/office.js",
    });

    assert.equal(rebound.status, 421);

    const named = await ask(server.port, {
      headers: { host: `localhost:${server.port}` },
      path: "/assets/office.js",
    });

    assert.equal(named.status, 200);
  });

  it("signs a page in once per handoff, and drops the nonce from the address", async () => {
    const server = await built();
    const { handoffUrl, origin } = server.handoff();
    assert.equal(origin, `http://127.0.0.1:${server.port}`);
    const { pathname, search } = new URL(handoffUrl);
    const first = await ask(server.port, { path: `${pathname}${search}` });
    assert.equal(first.status, 303);
    assert.equal(first.headers.location, `${origin}/`);
    assert.match(first.headers["set-cookie"]?.[0] ?? "", /HttpOnly; SameSite=Strict; Path=\//u);
    const again = await ask(server.port, { path: `${pathname}${search}` });
    assert.equal(again.status, 303);
    assert.equal(again.headers["set-cookie"], undefined);
  });

  it("shows the office only to a signed-in page, under the page's policy", async () => {
    const server = await built();
    const signedOut = await ask(server.port, { path: "/" });
    assert.equal(signedOut.status, 401);
    assert.ok(signedOut.body.includes("Open IdleBiz"));
    const cookie = await signIn(server);
    const office = await ask(server.port, { headers: { cookie }, path: "/" });
    assert.equal(office.status, 200);
    assert.ok(office.body.includes("<title>office</title>"));
    assert.ok(office.headers["content-security-policy"]?.includes("connect-src 'self';"));
    assert.ok(office.headers["content-security-policy"]?.includes("frame-ancestors 'none'"));
    assert.equal(office.headers["cache-control"], "no-store");
  });

  it("serves the page's own files, and nothing else of the folder or past it", async () => {
    const server = await built();
    const script = await ask(server.port, { path: "/assets/office.js" });
    assert.equal(script.status, 200);
    assert.equal(script.headers["content-type"], "text/javascript; charset=utf-8");
    assert.equal(script.headers["x-content-type-options"], "nosniff");

    for (const refused of ["/notes.txt", "/assets/missing.js", "/%2e%2e/escape.js", "/%E0%A4%A"]) {
      const answer = await ask(server.port, { path: refused });
      assert.equal(answer.status, 404, refused);
    }

    const posted = await ask(server.port, { method: "POST", path: "/assets/office.js" });
    assert.equal(posted.status, 405);
  });

  it("answers main's calls for the signed-in page, from its own origin alone", async () => {
    const server = await built();

    const call = (headers: Record<string, string>) =>
      ask(server.port, {
        body: JSON.stringify({ json: null }),
        headers: { "content-type": "application/json", ...headers },
        method: "POST",
        path: `${RPC_PREFIX}/company/get`,
      });

    const anonymous = await call({ "sec-fetch-site": "same-origin" });
    assert.equal(anonymous.status, 401);
    assert.partialDeepStrictEqual(parseJson(anonymous.body), { ok: false });
    const cookie = await signIn(server);
    const sameSite = await call({ cookie, "sec-fetch-site": "same-site" });
    assert.equal(sameSite.status, 403);
    const otherOrigin = await call({ cookie, origin: "http://127.0.0.1:1" });
    assert.equal(otherOrigin.status, 403);
    assert.deepEqual(calls, []);
    const own = await call({ cookie, "sec-fetch-site": "same-origin" });
    assert.equal(own.status, 200);
    assert.deepEqual(parseJson(own.body), { json: null });
    const byOrigin = await call({ cookie, origin: server.origin });
    assert.equal(byOrigin.status, 200);
    assert.deepEqual(calls, [`${RPC_PREFIX}/company/get`, `${RPC_PREFIX}/company/get`]);

    const unknown = await ask(server.port, {
      headers: { cookie, "sec-fetch-site": "same-origin" },
      method: "POST",
      path: `${RPC_PREFIX}/company/nothing`,
    });

    assert.equal(unknown.status, 404);
  });

  it("answers the founder's commands on their bearer, never a page that carries it", async () => {
    const server = await built();

    const call = (headers: Record<string, string>) =>
      ask(server.port, {
        body: JSON.stringify({ json: null }),
        headers: { "content-type": "application/json", ...headers },
        method: "POST",
        path: `${RPC_PREFIX}/company/get`,
      });

    const bearer = `Bearer ${server.founderToken}`;
    const wrong = await call({ authorization: "Bearer not-it" });
    assert.equal(wrong.status, 401);
    const fromPage = await call({ authorization: bearer, origin: server.origin });
    assert.equal(fromPage.status, 403);
    const fetched = await call({ authorization: bearer, "sec-fetch-site": "same-origin" });
    assert.equal(fetched.status, 403);
    assert.deepEqual(calls, []);
    const command = await call({ authorization: bearer });
    assert.equal(command.status, 200);
    assert.deepEqual(calls, [`${RPC_PREFIX}/company/get`]);
  });

  it("ends a page's open event stream as it stops", async () => {
    const server = await built();
    const cookie = await signIn(server);

    // oxlint-disable-next-line promise/avoid-new -- wraps a callback API
    const ended = new Promise<string>((resolve, reject) => {
      const req = request(
        {
          headers: { cookie, host: `127.0.0.1:${server.port}`, "sec-fetch-site": "same-origin" },
          host: "127.0.0.1",
          method: "POST",
          path: EVENTS,
          port: server.port,
        },
        (res) => {
          let text = "";
          res.on("data", (chunk: Buffer) => {
            text += chunk.toString("utf-8");
            void server.stop();
          });
          res.on("close", () => resolve(text));
        },
      );

      req.on("error", reject);
      req.end();
    });

    assert.equal(await ended, ": open\n\n");
  });

  it("takes the page's files from a dev server for the signed-in page alone", async () => {
    const vite = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`vite answered ${req.url ?? ""}`);
    });

    const vitePort = await listenLoopback(vite, "a stand-in dev server");

    try {
      const server = await start({ kind: "dev", origin: `http://localhost:${vitePort}` });
      servers.push(server);
      const anonymous = await ask(server.port, { path: "/@fs/etc/hosts" });
      assert.equal(anonymous.status, 401);
      const cookie = await signIn(server);
      const document = await ask(server.port, { headers: { cookie }, path: "/" });
      assert.equal(document.body, "vite answered /index.html");
      const module = await ask(server.port, { headers: { cookie }, path: "/src/main.tsx?t=1" });
      assert.equal(module.body, "vite answered /src/main.tsx?t=1");
    } finally {
      const closed = once(vite, "close");
      vite.close();
      await closed;
    }
  });

  it("names its port for the sandbox while it answers, and drops it once stopped", async () => {
    const server = await built();
    assert.ok(pagePorts().includes(server.port));
    await server.stop();
    assert.ok(!pagePorts().includes(server.port));
  });
});

describe("the page's dev server", () => {
  it("is a loopback http origin, and nothing else", () => {
    assert.equal(devPageOrigin("http://localhost:31100"), "http://localhost:31100");
    assert.equal(devPageOrigin("http://127.0.0.1:31100/"), "http://127.0.0.1:31100");

    for (const refused of [
      "https://localhost:31100",
      "http://example.com:31100",
      "http://me@localhost:31100",
      "file:///tmp/page",
      "not a url",
    ]) {
      assert.throws(() => devPageOrigin(refused), /loopback http origin/u, refused);
    }
  });
});
