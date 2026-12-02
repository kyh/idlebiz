import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it, mock } from "node:test";
import { BadRequestError } from "@repo/domain/errors";
import type { JsonValue } from "@repo/domain/json";
import { ControlPlane } from "../server/control-plane.ts";
import { MAX_ENV_VALUE_BYTES, MAX_REQUEST_BYTES, TOOL_SPECS } from "../server/tool-specs.ts";
import type { ToolName, ToolOutcome } from "../server/tool-specs.ts";
import { runCli } from "../program.ts";
import { callTool } from "./tools.ts";

afterEach(() => {
  mock.restoreAll();
});

const box = mkdtempSync(path.join(process.platform === "darwin" ? "/tmp" : tmpdir(), "ib-tools-"));
const controlPlane = new ControlPlane(() => path.join(box, "save"), path.join(box, "home"));

before(() => controlPlane.start());

after(() => {
  controlPlane.stop();
  rmSync(box, { force: true, recursive: true });
});

const noStdin = () => Promise.reject(new Error("nothing on stdin"));

const done = (text: string) => Promise.resolve<ToolOutcome>({ kind: "done", text });

const aRun = async (answer: (name: ToolName, raw: JsonValue) => Promise<ToolOutcome>) => {
  const calls: { name: ToolName; raw: JsonValue }[] = [];

  const handle = await controlPlane.registerRun(async (name, raw) => {
    calls.push({ name, raw });

    return await answer(name, raw);
  });

  return { calls, env: handle.env, release: handle.release };
};

describe("a company tool's verb", () => {
  it("sends its request to its tool and answers how it ended, in the server's prose", async () => {
    const run = await aRun(() => Promise.resolve({ kind: "held", text: "Held for the founder." }));

    try {
      const said = await callTool("message_team", '{"text":"shipped it"}', {
        env: run.env,
        stdin: noStdin,
      });

      assert.deepEqual(said, { kind: "held", text: "Held for the founder." });
      assert.deepEqual(run.calls, [{ name: "message_team", raw: { text: "shipped it" } }]);
    } finally {
      run.release();
    }
  });

  it("reads `-` from stdin, where an apostrophe needs no quoting", async () => {
    const run = await aRun(() => done("Asked."));

    try {
      await callTool("ask_boss", "-", {
        env: run.env,
        stdin: () => Promise.resolve(`{"question":"Can't we ship Friday?"}\n`),
      });
      assert.deepEqual(run.calls, [
        { name: "ask_boss", raw: { question: "Can't we ship Friday?" } },
      ]);
    } finally {
      run.release();
    }
  });

  it("sends a call given no request as `{}`, and any JSON request for the server to judge", async () => {
    const nobody = { kind: "done", text: "Nobody has posted yet." } as const;
    const run = await aRun(() => Promise.resolve(nobody));
    const io = { env: run.env, stdin: noStdin };

    try {
      assert.deepEqual(await callTool("read_team_chat", undefined, io), nobody);
      await callTool("read_team_chat", '{"limit":5}', io);
      assert.deepEqual(run.calls, [
        { name: "read_team_chat", raw: {} },
        { name: "read_team_chat", raw: { limit: 5 } },
      ]);
    } finally {
      run.release();
    }
  });

  it("sends the shortest JSON of a request, so a value set_env takes fits however it was escaped", async () => {
    const run = await aRun(() => done("Set."));
    const value = '"é'.repeat(Math.floor((MAX_ENV_VALUE_BYTES - 2) / 4));
    const typed = JSON.stringify({ name: "KEY", value }).replaceAll("é", String.raw`\u00e9`);
    assert.ok(Buffer.byteLength(typed) > MAX_REQUEST_BYTES);

    try {
      await callTool("set_env", typed, { env: run.env, stdin: noStdin });
      assert.deepEqual(run.calls, [{ name: "set_env", raw: { name: "KEY", value } }]);
      assert.equal(TOOL_SPECS.set_env.body.safeParse(run.calls[0]?.raw).success, true);
    } finally {
      run.release();
    }
  });

  it("refuses a request that is not JSON, saying how to send one", async () => {
    const run = await aRun(() => done("never"));

    try {
      const refused = callTool("message_team", "{text: hi}", { env: run.env, stdin: noStdin });
      await assert.rejects(refused, /message-team's request is not JSON/u);
      await assert.rejects(refused, /single-quoted, or - to read it from stdin/u);
      assert.deepEqual(run.calls, []);
    } finally {
      run.release();
    }
  });

  it("answers the server's refusal as an error", async () => {
    const run = await aRun(() =>
      Promise.reject(new BadRequestError('Send either {"question":"..."}')),
    );

    try {
      await assert.rejects(
        callTool("ask_boss", '{"action":"x"}', { env: run.env, stdin: noStdin }),
        /Send either \{"question":"\.\.\."\}/u,
      );
    } finally {
      run.release();
    }
  });

  it("answers a request heavier than a call may send with the server's refusal", async () => {
    const run = await aRun(() => done("never"));
    const value = "x".repeat(70_000);

    try {
      await assert.rejects(
        callTool("set_env", JSON.stringify({ name: "KEY", value }), {
          env: run.env,
          stdin: noStdin,
        }),
        { message: /^The request is \d+ bytes, over the 65536 a call may send\.$/u },
      );
      assert.deepEqual(run.calls, []);
    } finally {
      run.release();
    }
  });

  it("says the company did not answer once the run has settled, which closes its socket", async () => {
    const run = await aRun(() => done("never"));
    run.release();
    await assert.rejects(
      callTool("read_bets", undefined, { env: run.env, stdin: noStdin }),
      /the company did not answer/u,
    );
  });

  it("answers only inside a run", async () => {
    await assert.rejects(
      callTool("read_bets", undefined, { env: {}, stdin: noStdin }),
      /company tools answer only inside an employee's run/u,
    );
  });

  for (const socket of ["run.sock", "./run.sock", "$IDLEBIZ_API_SOCKET"]) {
    it(`calls on no socket but one the run was handed, whose path is absolute: ${socket}`, async () => {
      const env = { IDLEBIZ_API_SOCKET: socket, IDLEBIZ_RUN_TOKEN: "token" };
      await assert.rejects(
        callTool("read_bets", undefined, { env, stdin: noStdin }),
        /IDLEBIZ_API_SOCKET must be the socket the run was handed/u,
      );
    });
  }

  it("calls as no other run: a teammate's token on this run's socket is refused", async () => {
    const lead = await aRun(() => done("never"));
    const teammate = await aRun(() => done("never"));

    try {
      const env = {
        IDLEBIZ_API_SOCKET: teammate.env.IDLEBIZ_API_SOCKET,
        IDLEBIZ_RUN_TOKEN: lead.env.IDLEBIZ_RUN_TOKEN,
      };

      await assert.rejects(
        callTool("read_bets", undefined, { env, stdin: noStdin }),
        /unknown or expired run token/u,
      );
      assert.deepEqual([...lead.calls, ...teammate.calls], []);
    } finally {
      lead.release();
      teammate.release();
    }
  });

  it("says the company did not answer once the server is gone", async () => {
    const run = await aRun(() => done("never"));
    controlPlane.stop();

    try {
      await assert.rejects(
        callTool("read_bets", undefined, { env: run.env, stdin: noStdin }),
        /the company did not answer/u,
      );
    } finally {
      await controlPlane.start();
    }
  });
});

const captured = () => {
  const stdout = mock.method(process.stdout, "write");
  const stderr = mock.method(process.stderr, "write");

  return {
    err: () => stderr.mock.calls.map(({ arguments: [chunk] }) => String(chunk)).join(""),
    out: () => stdout.mock.calls.map(({ arguments: [chunk] }) => String(chunk)).join(""),
  };
};

describe("the idlebiz command", () => {
  after(() => {
    mock.restoreAll();
  });

  it("lists every tool's verb beside serve", async () => {
    const io = captured();
    assert.equal(await runCli(["--help"]), 0);
    assert.ok(io.out().includes("serve"));
    assert.ok(io.out().includes("ask-boss"));
    assert.ok(io.out().includes("create-payment-link"));
    mock.restoreAll();
  });

  for (const verb of ["ask-boss", "ask_boss"]) {
    it(`prints ${verb}'s whole doc for --help`, async () => {
      const io = captured();
      assert.equal(await runCli([verb, "--help"]), 0);
      assert.ok(io.out().includes("idlebiz ask-boss: hand the founder something only they can do"));
      assert.ok(io.out().includes(`idlebiz ask-boss '{"action":`));
      assert.ok(io.out().includes("exits 0 when it did what you asked; 1 when it was refused"));
      mock.restoreAll();
    });
  }

  it("names the lead's tools as the lead's", async () => {
    const io = captured();
    await runCli(["hire", "--help"]);
    assert.ok(io.out().includes("Only the team lead's runs may call it."));
    mock.restoreAll();
  });

  for (const [argv, why] of [
    [
      ["message-team", "--text", "hi"],
      "message-team takes its request as one JSON argument, not --text",
    ],
    [["message-team", "{", "}"], "message-team takes one request"],
    [["no-such-tool"], "Unknown command"],
  ] as const) {
    it(`refuses ${JSON.stringify(argv)}, exiting 1 with why on stderr`, async () => {
      const io = captured();
      assert.equal(await runCli(argv), 1);
      assert.ok(io.err().includes(why));
      assert.equal(io.out(), "");
      mock.restoreAll();
    });
  }
});
