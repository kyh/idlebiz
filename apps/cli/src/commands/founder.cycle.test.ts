import { RPCHandler } from "@orpc/server/node";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { zeroUsage } from "@repo/agent-driver/events";
import { RPC_PREFIX } from "@repo/contract/routes";
import { parseJson } from "@repo/domain/json";
import { waitFor } from "@repo/test-support/wait-for";
import { z } from "zod";
import type { RunResult } from "../server/agents/runner-pool.ts";
import { sendEmail } from "../server/mail/email.ts";
import { founderActions } from "../server/page/founder-actions.ts";
import { openFounderDoor } from "../server/page/founder-door.ts";
import type { KeepAwake } from "../server/app/keep-awake.ts";
import { createPageRouter } from "../server/page/router.ts";
import { startPageServer } from "../server/page/server.ts";
import type { PageServer } from "../server/page/server.ts";
import { createScheduler } from "../server/scheduler.ts";
import type { EmployeeRunner } from "../server/scheduler.ts";
import * as store from "../server/store/store.ts";
import { unaskedIntegrations } from "../server/test-support/integrations.ts";
import { answerFetch, interceptNetwork, passLoopback } from "../server/test-support/network.ts";
import { foundAcme, freshSave, hire } from "../server/test-support/save.ts";
import { fakeStripeCli, unheardConnections } from "../server/test-support/stripe-cli.ts";
import { founderVerbs } from "./founder.ts";
import type { FounderIo } from "./founder.ts";

interceptNetwork();

const root = freshSave();

fakeStripeCli();

const FROM = "Acme <hello@acme.dev>";

const WELCOME = {
  subject: "Welcome to Acme",
  text: "Hi Dana, thanks for signing up.",
  to: ["dana@studio.co"],
};

const asleep: KeepAwake = { hold: () => {} };

const runs: string[] = [];

const mailingEmployee: EmployeeRunner = {
  pickRunner: () => "claude",
  restingRunner: () => null,
  runTask: async (emp, _company, task, _onEvent, tools): Promise<RunResult> => {
    runs.push(`${emp.id}: ${task.title}`);
    const said = await tools.call("send_email", WELCOME);
    const ask = tools.asks.current();

    return {
      outcome: ask === null ? { kind: "done" } : { ask, kind: "blocked" },
      sessions: [],
      summary: said.text,
      usage: zeroUsage(),
    };
  },
  runsSandboxed: () => true,
  signedIn: () => true,
};

const scheduler = createScheduler(mailingEmployee, asleep, { ...unaskedIntegrations, sendEmail });

const rpc = new RPCHandler(
  createPageRouter({
    connections: unheardConnections(),
    founder: founderActions(scheduler),
    resetGame: () => Promise.resolve(),
  }),
);

let server: PageServer | null = null;

const served = () => {
  if (server === null) {
    throw new Error("no page server");
  }

  return server;
};

before(async () => {
  server = await startPageServer({
    handleRpc: async (request, response) => {
      const { matched } = await rpc.handle(request, response, { context: {}, prefix: RPC_PREFIX });

      return matched;
    },
    page: { kind: "dev", origin: "http://127.0.0.1:9" },
  });
});

after(async () => {
  scheduler.stop();
  await served().stop();
});

const resend: { path: string; body: unknown }[] = [];

beforeEach(() => {
  runs.length = 0;
  resend.length = 0;
  foundAcme([hire("Mae", "General Manager")]);
  openFounderDoor(root, {
    origin: served().origin,
    pid: process.pid,
    token: served().founderToken,
  });
  answerFetch((url, init) => {
    const { pathname } = new URL(url);
    resend.push({
      body: init.body === undefined ? null : parseJson(z.string().parse(init.body)),
      path: pathname,
    });

    return pathname === "/emails" ? Response.json({ id: "mail-1" }) : Response.json({ data: [] });
  });
  passLoopback();
});

const founder = (terminal: { typed: string } | null) => {
  const lines: string[] = [];

  const io: FounderIo = {
    ask: () => Promise.resolve(terminal?.typed ?? ""),
    env: { IDLEBIZ_ROOT_DIR: root },
    out: (line) => lines.push(line),
    stdin: () => Promise.resolve(""),
    terminal: terminal !== null,
  };

  return { io, lines };
};

const maeIdle = () => store.getEmployee("mae")?.status === "idle";

describe("a company run from the founder's commands", () => {
  it("connects mail, wakes the lead, holds the mail for a sign-off typed at a terminal, then sends it", async () => {
    const agent = founder(null);
    await founderVerbs.connect(agent.io, "email", { from: FROM, inbox: undefined });
    assert.deepEqual(
      resend.map((r) => r.path),
      ["/domains"],
    );

    await founderVerbs.tell(agent.io, "@mae welcome Dana, who just signed up");
    await waitFor(() => assert.ok(runs.length === 1 && maeIdle()));

    const inbox = founder(null);
    await founderVerbs.inbox(inbox.io);
    assert.match(
      inbox.lines.join("\n"),
      /sign off \(email\): email "Welcome to Acme" from Acme <hello@acme\.dev> to dana@studio\.co/u,
    );
    assert.deepEqual(
      resend.map((r) => r.path),
      ["/domains"],
    );

    const held = store.listOpenTasks().find((t) => t.state.kind === "blocked");
    assert.ok(held);
    await assert.rejects(founderVerbs.approve(agent.io, held.id), /needs you at a terminal/u);
    assert.equal(runs.length, 1);

    const kai = founder({ typed: "approve" });
    await founderVerbs.approve(kai.io, held.id);
    await waitFor(() => assert.ok(runs.length === 2 && maeIdle()));

    assert.partialDeepStrictEqual(resend.at(-1), {
      body: { from: FROM, subject: WELCOME.subject, text: WELCOME.text, to: WELCOME.to },
      path: "/emails",
    });

    const status = founder(null);
    await founderVerbs.status(status.io);
    assert.equal(status.lines.at(-1), "Nothing waits on you.");
    assert.match(status.lines.join("\n"), /email ✓/u);
  });
});
