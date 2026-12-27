import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { zeroUsage } from "@repo/agent-driver/events";
import { parseJson } from "@repo/domain/json";
import { waitFor } from "@repo/test-support/wait-for";
import { z } from "zod";
import type { RunResult } from "../server/agents/runner-pool.ts";
import { sendEmail } from "../server/mail/email.ts";
import { founderActions } from "../server/page/founder-actions.ts";
import type { KeepAwake } from "../server/app/keep-awake.ts";
import { createPageRouter } from "../server/page/router.ts";
import { createScheduler } from "../server/scheduler.ts";
import type { EmployeeRunner } from "../server/scheduler.ts";
import * as store from "../server/store/store.ts";
import { unaskedIntegrations } from "../server/test-support/integrations.ts";
import { answerFetch, interceptNetwork, passLoopback } from "../server/test-support/network.ts";
import { servePage } from "../server/test-support/page.ts";
import { foundAcme, freshSave, hire } from "../server/test-support/save.ts";
import { fakeStripeCli, unheardConnections } from "../server/test-support/stripe-cli.ts";
import { founderShell } from "./test-support/founder-shell.ts";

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

servePage(
  root,
  createPageRouter({
    connections: unheardConnections(),
    founder: founderActions(scheduler),
    resetGame: () => Promise.resolve(),
  }),
);

after(() => {
  scheduler.stop();
});

const resend: { path: string; body: unknown }[] = [];

beforeEach(() => {
  runs.length = 0;
  resend.length = 0;
  foundAcme([hire("Mae", "General Manager")]);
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

const maeIdle = () => store.getEmployee("mae")?.status === "idle";

describe("a company run from the founder's commands", () => {
  it("connects mail, wakes the lead, holds the mail for a sign-off typed at a terminal, then sends it", async () => {
    const agent = founderShell(root);
    await agent.run("connect", "email", "--from", FROM);
    assert.deepEqual(
      resend.map((r) => r.path),
      ["/domains"],
    );

    await agent.run("tell", "@mae welcome Dana, who just signed up");
    await waitFor(() => assert.ok(runs.length === 1 && maeIdle()));

    const inbox = founderShell(root);
    await inbox.run("inbox");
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
    await assert.rejects(agent.run("approve", held.id), /needs you at a terminal/u);
    assert.equal(runs.length, 1);

    const kai = founderShell(root, { typed: "approve" });
    await kai.run("approve", held.id);
    await waitFor(() => assert.ok(runs.length === 2 && maeIdle()));

    assert.partialDeepStrictEqual(resend.at(-1), {
      body: { from: FROM, subject: WELCOME.subject, text: WELCOME.text, to: WELCOME.to },
      path: "/emails",
    });

    const status = founderShell(root);
    await status.run("status");
    assert.equal(status.lines.at(-1), "Nothing waits on you.");
    assert.match(status.lines.join("\n"), /email ✓/u);
  });
});
