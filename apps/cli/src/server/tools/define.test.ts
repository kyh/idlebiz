import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it, mock } from "node:test";
import { BadRequestError } from "@repo/domain/errors";
import type { RunContext } from "./define.ts";
import {
  BET,
  BOUND_ACTION,
  DEPLOYED,
  HANDOFF,
  VERCEL,
  answerText,
  connectVercel,
  deployingRun,
  runAs,
} from "../test-support/tools.ts";
import { freshSave } from "../test-support/save.ts";
import * as store from "../store/store.ts";
import { callTool } from "./index.ts";
import { ControlPlane } from "../control-plane.ts";
import { runCli } from "../../program.ts";
import { restoreEnv, stubEnv } from "@repo/test-support/env";

afterEach(restoreEnv);

afterEach(() => {
  mock.restoreAll();
});

const root = freshSave();

describe("company tools", () => {
  it("turns the lead's tools away from anyone else, before looking at the body", async () => {
    const { ctx } = runAs("priya");
    assert.deepEqual(await callTool(ctx, "open_bet", {}), {
      kind: "refused",
      text: "Only the team lead opens bets — pitch it in the team room.",
    });
    assert.deepEqual(store.listBets(), []);
  });

  it("answers what a tool did as done", async () => {
    const { ctx } = runAs("priya");
    assert.deepEqual(await callTool(ctx, "message_team", { text: "on it" }), {
      kind: "done",
      text: "Posted to the team room.",
    });
  });

  it("answers with the store's refusal, as refused, rather than failing the call", async (t) => {
    const logged = t.mock.method(console, "error");
    const { ctx } = runAs("mae");
    assert.deepEqual(await callTool(ctx, "kill_bet", { reason: "dud", slug: "no-such-bet" }), {
      kind: "refused",
      text: 'no live bet "no-such-bet"',
    });
    assert.equal(logged.mock.callCount(), 0);
  });

  it("answers what a tool turns down by its own check as refused", async () => {
    const { ctx } = runAs("mae");
    assert.deepEqual(await callTool(ctx, "release", { slug: "mae" }), {
      kind: "refused",
      text: "You can't release yourself.",
    });
  });

  it("answers a fault too, so the run goes on, and reports it", async (t) => {
    const logged = t.mock.method(console, "error");
    const { ctx } = runAs("mae");
    const fault = new TypeError("cannot read the queue");

    const broken: RunContext = {
      ...ctx,
      assign: () => {
        throw fault;
      },
    };

    assert.deepEqual(await callTool(broken, "delegate", HANDOFF), {
      kind: "fault",
      text: fault.message,
    });
    assert.deepEqual(
      logged.mock.calls.map(({ arguments: [label, detail] }) => [String(label), detail === fault]),
      [["[tool delegate]", true]],
    );
  });

  it("calls a body that does not parse the caller's error", async () => {
    const { ctx } = runAs("mae");
    await assert.rejects(answerText(ctx, "open_bet", { ...BET, target: -1 }), BadRequestError);
    await assert.rejects(answerText(ctx, "open_bet", { ...BET, target: 1 }), /at least 10/u);
    assert.deepEqual(store.listBets(), []);
  });

  it("keeps the first thing a run asks the founder, refusing the next", async () => {
    const { ctx, asked } = runAs("priya");
    assert.partialDeepStrictEqual(await callTool(ctx, "ask_boss", { question: "Ship it?" }), {
      kind: "done",
    });

    const unsent = await callTool(ctx, "request_integration", {
      kind: "vercel",
      reason: "to deploy",
    });

    assert.equal(unsent?.kind, "refused");
    assert.ok(unsent?.text.includes("The founder was not asked"));
    assert.deepEqual(asked, [{ question: "Ship it?", type: "question" }]);
    assert.deepEqual(ctx.asks.current(), { question: "Ship it?", type: "question" });
  });
});

describe("an idlebiz verb, through the control plane to the tools", () => {
  const box = mkdtempSync(path.join(process.platform === "darwin" ? "/tmp" : tmpdir(), "ib-verb-"));
  const plane = new ControlPlane(() => path.join(box, "save"), path.join(box, "home"));

  before(() => plane.start());
  after(() => {
    plane.stop();
    rmSync(box, { force: true, recursive: true });
  });

  const typed = async (ctx: RunContext, argv: readonly string[]) => {
    const handle = await plane.registerRun((name, raw) => callTool(ctx, name, raw));
    stubEnv("IDLEBIZ_API_SOCKET", handle.env.IDLEBIZ_API_SOCKET);
    stubEnv("IDLEBIZ_RUN_TOKEN", handle.env.IDLEBIZ_RUN_TOKEN);
    const stdout = mock.method(process.stdout, "write");
    const stderr = mock.method(process.stderr, "write");

    try {
      const code = await runCli(argv);

      return {
        code,
        err: stderr.mock.calls.map(({ arguments: [chunk] }) => String(chunk)).join(""),
        out: stdout.mock.calls.map(({ arguments: [chunk] }) => String(chunk)).join(""),
      };
    } finally {
      stdout.mock.restore();
      stderr.mock.restore();
      restoreEnv();
      handle.release();
    }
  };

  it("exits 0 on a call done, printing what it did", async () => {
    const { ctx } = runAs("priya");
    assert.deepEqual(await typed(ctx, ["message-team", '{"text":"on it"}']), {
      code: 0,
      err: "",
      out: "Posted to the team room.\n",
    });
  });

  for (const [what, who, argv, why] of [
    [
      "the lead's tool, typed by anyone else",
      "priya",
      ["open-bet", JSON.stringify(BET)],
      "Only the team lead opens bets — pitch it in the team room.",
    ],
    [
      "the store's refusal",
      "mae",
      ["kill-bet", '{"reason":"dud","slug":"no-such-bet"}'],
      'no live bet "no-such-bet"',
    ],
  ] as const) {
    it(`exits 1 on ${what}, printing why`, async () => {
      const { ctx } = runAs(who);
      assert.deepEqual(await typed(ctx, argv), { code: 1, err: "", out: `${why}\n` });
    });
  }

  it("exits 1 on a request its tool does not take, with the server's why on stderr", async () => {
    const { ctx } = runAs("priya");
    const answered = await typed(ctx, ["read-team-chat", '{"limit":5}']);
    assert.partialDeepStrictEqual(answered, { code: 1, out: "" });
    assert.ok(answered.err.includes('Unrecognized key: "limit"'));
  });

  it("exits 4 on a deploy held for the founder's sign-off, so a chain after it stops", async () => {
    connectVercel(root);
    const { ctx, deploys } = deployingRun(DEPLOYED);
    store.setProductVercel("acme", VERCEL);
    assert.deepEqual(await typed(ctx, ["deploy"]), {
      code: 4,
      err: "",
      out: `Held for the founder's sign-off on "${BOUND_ACTION}". End your turn: the task resumes on their answer, and calling the tool again then runs it.\n`,
    });
    assert.deepEqual(deploys, []);
  });

  it("exits 2 on a fault, printing it, and reports it", async (t) => {
    const logged = t.mock.method(console, "error", () => {});
    const { ctx } = runAs("mae");
    const fault = new TypeError("cannot read the queue");

    const broken: RunContext = {
      ...ctx,
      assign: () => {
        throw fault;
      },
    };

    assert.deepEqual(await typed(broken, ["delegate", JSON.stringify(HANDOFF)]), {
      code: 2,
      err: "",
      out: `${fault.message}\n`,
    });
    assert.deepEqual(
      logged.mock.calls.map(({ arguments: [label, detail] }) => [String(label), detail === fault]),
      [["[tool delegate]", true]],
    );
  });
});
