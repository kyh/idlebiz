import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { OutgoingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ControlPlane, SOCKET_PATH_MAX_BYTES, runSocketPath, socketDirs } from "./control-plane.ts";
import type { ToolOutcome } from "./tool-specs.ts";

const box = mkdtempSync(path.join(process.platform === "darwin" ? "/tmp" : tmpdir(), "ib-cp-"));
const root = path.join(box, "save");
const home = path.join(box, "home");
const controlPlane = new ControlPlane(() => root, home);

before(() => controlPlane.start());

after(() => {
  controlPlane.stop();
  rmSync(box, { force: true, recursive: true });
});

const done = (text: string) => Promise.resolve<ToolOutcome>({ kind: "done", text });

const permissions = (file: string) => statSync(file).mode.toString(8).slice(-3);

interface Answer {
  status: number | undefined;
  body: string;
}

const call = (
  socket: string,
  route: string,
  token: string,
  body: string | null,
  beforeBody: () => void = () => {},
) =>
  // oxlint-disable-next-line promise/avoid-new -- wraps a callback API
  new Promise<Answer>((resolve, reject) => {
    const headers: OutgoingHttpHeaders = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    };

    if (body !== null) {
      headers.expect = "100-continue";
    }

    const req = request(
      {
        headers,
        host: "idlebiz",
        method: body === null ? "GET" : "POST",
        path: route,
        socketPath: socket,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () =>
          resolve({ body: Buffer.concat(chunks).toString("utf-8"), status: res.statusCode }),
        );
      },
    );

    req.on("error", reject);

    if (body === null) {
      req.end();

      return;
    }

    req.on("continue", () => {
      beforeBody();
      req.end(body);
    });
    req.flushHeaders();
  });

describe("run-scoped control-plane requests", () => {
  for (const released of [false, true]) {
    it(`checks the run token after reading the body (released: ${String(released)})`, async () => {
      const calls: string[] = [];

      const handle = await controlPlane.registerRun((name, raw) => {
        calls.push(`${name} ${JSON.stringify(raw)}`);

        return done("created");
      });

      try {
        const { status } = await call(
          handle.socket,
          "/v1/create_product",
          handle.env.IDLEBIZ_RUN_TOKEN,
          JSON.stringify({ description: "Ships widgets", name: "Widget" }),
          () => {
            if (released) {
              handle.release();
            }
          },
        );

        assert.equal(status, released ? 401 : 200);
        assert.deepEqual(
          calls,
          released ? [] : ['create_product {"description":"Ships widgets","name":"Widget"}'],
        );
      } finally {
        handle.release();
      }
    });
  }

  it("refuses a request still reading its body when the plane stops", async () => {
    const calls: string[] = [];

    const handle = await controlPlane.registerRun((name) => {
      calls.push(name);

      return done("created");
    });

    try {
      const { status } = await call(
        handle.socket,
        "/v1/create_product",
        handle.env.IDLEBIZ_RUN_TOKEN,
        JSON.stringify({ description: "Ships widgets", name: "Widget" }),
        () => {
          controlPlane.stop();
        },
      );

      assert.equal(status, 401);
      assert.deepEqual(calls, []);
    } finally {
      handle.release();
      await controlPlane.start();
    }
  });

  it("serves an answer a tool gives only once its work is done", async () => {
    const { promise: called, resolve: arrive } = Promise.withResolvers<string>();
    const { promise: deployed, resolve: finish } = Promise.withResolvers<ToolOutcome>();

    const handle = await controlPlane.registerRun((name) => {
      arrive(name);

      return deployed;
    });

    try {
      const answer = call(handle.socket, "/v1/deploy", handle.env.IDLEBIZ_RUN_TOKEN, "{}");
      assert.equal(await called, "deploy");
      finish({ kind: "done", text: "Deployed Acme to production: https://acme.vercel.app" });
      const res = await answer;
      assert.equal(res.status, 200);
      assert.deepEqual(JSON.parse(res.body), {
        kind: "done",
        ok: true,
        text: "Deployed Acme to production: https://acme.vercel.app",
      });
    } finally {
      handle.release();
    }
  });

  for (const [why, body] of [
    ["heavier than a call may send", JSON.stringify({ name: "KEY", value: "x".repeat(70_000) })],
    ["not JSON", "{name: KEY}"],
  ] as const) {
    it(`refuses a request ${why} as the caller's to fix`, async () => {
      const calls: string[] = [];

      const handle = await controlPlane.registerRun((name) => {
        calls.push(name);

        return done("set");
      });

      try {
        const res = await call(handle.socket, "/v1/set_env", handle.env.IDLEBIZ_RUN_TOKEN, body);
        assert.equal(res.status, 400);
        assert.partialDeepStrictEqual(JSON.parse(res.body), { ok: false });
        assert.deepEqual(calls, []);
      } finally {
        handle.release();
      }
    });
  }

  it("knows a run by the socket it was reached on: another run's token there is refused", async () => {
    const heard: string[] = [];

    const lead = await controlPlane.registerRun((name) => {
      heard.push(`lead ${name}`);

      return done("ok");
    });

    const teammate = await controlPlane.registerRun((name) => {
      heard.push(`teammate ${name}`);

      return done("ok");
    });

    try {
      assert.notEqual(lead.socket, teammate.socket);
      assert.notEqual(lead.env.IDLEBIZ_RUN_TOKEN, teammate.env.IDLEBIZ_RUN_TOKEN);
      const crossed = await call(teammate.socket, "/v1/open_bet", lead.env.IDLEBIZ_RUN_TOKEN, "{}");
      assert.equal(crossed.status, 401);

      const own = await call(
        teammate.socket,
        "/v1/read_team_chat",
        teammate.env.IDLEBIZ_RUN_TOKEN,
        "{}",
      );

      assert.equal(own.status, 200);
      assert.deepEqual(heard, ["teammate read_team_chat"]);
    } finally {
      lead.release();
      teammate.release();
    }
  });

  it("makes each socket the founder's alone, in a folder only the founder's user opens, and removes it when the run settles", async () => {
    const handle = await controlPlane.registerRun(() => done("never"));
    assert.equal(path.dirname(handle.socket), socketDirs(root, home).inSave);
    assert.equal(handle.env.IDLEBIZ_API_SOCKET, handle.socket);
    assert.equal(statSync(handle.socket).isSocket(), true);
    assert.equal(permissions(handle.socket), "600");
    assert.equal(permissions(path.dirname(handle.socket)), "700");
    const token = handle.env.IDLEBIZ_RUN_TOKEN;

    const missing = await Promise.all([
      call(handle.socket, "/v1/nothing", token, "{}"),
      call(handle.socket, "/v1/read-team-chat", token, "{}"),
      call(handle.socket, "/v1/read_team_chat", token, null),
    ]);

    assert.deepEqual(
      missing.map(({ status }) => status),
      [404, 404, 404],
    );
    handle.release();
    assert.equal(existsSync(handle.socket), false);
  });

  it("sweeps what a crash left behind at start, and hands a run no socket once stopped", async () => {
    controlPlane.stop();
    await assert.rejects(
      controlPlane.registerRun(() => done("never")),
      /control plane not started/u,
    );
    const { inSave, aside } = socketDirs(root, home);

    for (const dir of [inSave, aside]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "stale"), "");
    }

    await controlPlane.start();
    assert.equal(existsSync(path.join(inSave, "stale")), false);
    assert.equal(existsSync(path.join(aside, "stale")), false);
    const handle = await controlPlane.registerRun(() => done("never"));
    assert.equal(existsSync(handle.socket), true);
    controlPlane.stop();
    assert.equal(existsSync(handle.socket), false);
    await controlPlane.start();
  });
});

describe("runSocketPath", () => {
  const id = "0123456789ab";

  it("puts a run's socket in the save, hidden from the company list", () => {
    assert.equal(
      runSocketPath("/Users/me/.idlebiz", "/Users/me", id),
      `/Users/me/.idlebiz/.run/${id}`,
    );
  });

  it("puts it in a folder in HOME named for the save when the save's path is too long", () => {
    const long = `/Users/me/${"deep/".repeat(20)}save`;
    const socket = runSocketPath(long, "/Users/me", id);
    assert.equal(socket, path.join(socketDirs(long, "/Users/me").aside, id));
    assert.equal(socket.startsWith("/Users/me/.idlebiz-run/"), true);
    assert.ok(Buffer.byteLength(socket) <= SOCKET_PATH_MAX_BYTES);
    assert.notEqual(path.dirname(runSocketPath(`${long}2`, "/Users/me", id)), path.dirname(socket));
  });

  it("refuses, naming macOS's limit, when neither fits", () => {
    const long = `/Users/${"x".repeat(100)}`;
    assert.throws(
      () => runSocketPath(`${long}/.idlebiz`, long, id),
      ({ message }: Error) =>
        message.includes(`longer than the ${SOCKET_PATH_MAX_BYTES} bytes macOS allows`),
    );
  });

  it("counts bytes, not characters", () => {
    const save = `/${"é".repeat(45)}`;
    assert.ok(save.length + "/.run/".length + id.length <= SOCKET_PATH_MAX_BYTES);
    assert.equal(runSocketPath(save, "/Users/me", id).startsWith("/Users/me/.idlebiz-run/"), true);
  });
});
