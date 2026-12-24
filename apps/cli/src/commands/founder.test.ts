import { RPCHandler } from "@orpc/server/node";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { RPC_PREFIX } from "@repo/contract/routes";
import { founderActions } from "../server/page/founder-actions.ts";
import { closeFounderDoor, openFounderDoor } from "../server/page/founder-door.ts";
import { createPageRouter } from "../server/page/router.ts";
import { startPageServer } from "../server/page/server.ts";
import type { PageServer } from "../server/page/server.ts";
import * as store from "../server/store/store.ts";
import { foundAcme, freshSave, hire } from "../server/test-support/save.ts";
import { fakeStripeCli, unheardConnections } from "../server/test-support/stripe-cli.ts";
import { founderVerbs } from "./founder.ts";
import type { FounderIo } from "./founder.ts";

const root = freshSave();
const cli = fakeStripeCli();
const enqueued: string[] = [];

const rpc = new RPCHandler(
  createPageRouter({
    connections: unheardConnections(),
    founder: founderActions({
      announce: (task) => {
        enqueued.push(task.id);

        return task;
      },
      enqueue: (taskId) => {
        enqueued.push(taskId);

        return store.getTask(taskId);
      },
      file: () => {
        throw new Error("these tests file nothing");
      },
    }),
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

after(() => served().stop());

beforeEach(() => {
  enqueued.length = 0;
  foundAcme([hire("Mae")]);
  openFounderDoor(root, {
    origin: served().origin,
    pid: process.pid,
    token: served().founderToken,
  });
});

const founderAt = (terminal: { typed: string } | null, piped = "") => {
  const lines: string[] = [];

  const io: FounderIo = {
    ask: () => Promise.resolve(terminal?.typed ?? ""),
    env: { IDLEBIZ_ROOT_DIR: root },
    out: (line) => lines.push(line),
    stdin: () => Promise.resolve(piped),
    terminal: terminal !== null,
  };

  return { io, lines };
};

const DEPLOY = "npx vercel deploy --prod";

const heldDeploy = () => {
  const task = store.createTask({
    assigneeId: "mae",
    betId: null,
    origin: "work",
    title: "Ship it",
  });

  store.claimTask(task.id, "mae");
  store.lockTaskForRun(task.id, "run-1");
  store.settleTask(task.id, "run-1", {
    ask: { command: DEPLOY, rule: "deploy", type: "approval" },
    kind: "blocked",
    summary: null,
  });

  return task.id;
};

const stateOf = (taskId: string) => store.getTask(taskId)?.state.kind;

describe("the founder's commands", () => {
  it("tells the founder no IdleBiz runs on the save when main left no door", async () => {
    closeFounderDoor(root);
    const { io } = founderAt(null);
    await assert.rejects(founderVerbs.status(io), /no IdleBiz is running on /u);
  });

  it("shows the company at a glance, and what waits on the founder", async () => {
    heldDeploy();
    const { io, lines } = founderAt(null);
    await founderVerbs.status(io);
    assert.equal(lines[0], "Acme · software · autopilot on");
    assert.equal(lines.at(-1), "1 wait on you: idlebiz inbox");
  });

  it("lists a held sign-off with the command it would run", async () => {
    const taskId = heldDeploy();
    const { io, lines } = founderAt(null);
    await founderVerbs.inbox(io);
    assert.deepEqual(lines, [`${taskId}  Ship it\n  sign off (deploy): ${DEPLOY}`]);
  });

  it("signs off on nothing without a person at a terminal", async () => {
    const taskId = heldDeploy();
    const { io } = founderAt(null);
    await assert.rejects(founderVerbs.approve(io, taskId), /needs you at a terminal/u);
    assert.equal(stateOf(taskId), "blocked");
    assert.deepEqual(enqueued, []);
  });

  it("signs off only once the person types the confirmation", async () => {
    const taskId = heldDeploy();
    const shrugged = founderAt({ typed: "yes" });
    await assert.rejects(founderVerbs.approve(shrugged.io, taskId), /not signed off/u);
    assert.equal(stateOf(taskId), "blocked");
    const typed = founderAt({ typed: "approve" });
    await founderVerbs.approve(typed.io, taskId);
    assert.equal(typed.lines.at(-1), "Signed off.");
    assert.equal(enqueued.length, 1);
    assert.equal(store.holdsApproval(enqueued[0] ?? ""), true);
  });

  it("takes no answer for a held step: only a sign-off moves it", async () => {
    const taskId = heldDeploy();
    const { io } = founderAt(null);
    await assert.rejects(founderVerbs.answer(io, taskId, "go ahead"), /not awaiting an answer/u);
    assert.equal(stateOf(taskId), "blocked");
    assert.deepEqual(enqueued, []);
  });

  it("lets anyone refuse a held step, a terminal or not", async () => {
    const taskId = heldDeploy();
    const { io } = founderAt(null);
    await founderVerbs.deny(io, taskId);
    assert.equal(enqueued.length, 1);
    assert.equal(store.holdsApproval(enqueued[0] ?? ""), false);
  });

  it("refuses a sign-off on a task nothing holds", async () => {
    const { io } = founderAt({ typed: "approve" });
    await assert.rejects(founderVerbs.approve(io, "nope"), /no sign-off waits on nope/u);
  });

  it("posts to #team as the founder, and turns autopilot off", async () => {
    const { io } = founderAt(null);
    await founderVerbs.tell(io, "ship the landing page");
    assert.partialDeepStrictEqual(store.recentTeamMessages(1), [{ text: "ship the landing page" }]);
    await founderVerbs.autopilot(io, false);
    assert.equal(store.getCompany()?.autopilot, false);
  });

  it("asks for a key rather than send an empty one", async () => {
    const { io } = founderAt(null, "  \n");
    await assert.rejects(
      founderVerbs.connect(io, "whop", { from: undefined, inbox: undefined }),
      /no whop key/u,
    );
  });

  it("connects an account through Stripe, saying where to approve it and the code its page shows", async () => {
    cli.refuse("init", {
      code: "BROWSER_AUTH_REQUIRED",
      details: {
        browser_url: "https://dashboard.stripe.com/sign-in",
        verification_code: "calm-blue-sky",
      },
    });
    const { io, lines } = founderAt(null);

    await founderVerbs.connect(io, "vercel", { from: undefined, inbox: undefined });

    assert.ok(lines.includes("Connected vercel."));

    await founderVerbs.status(io);
    assert.ok(lines.some((line) => line.startsWith("Accounts:") && line.includes("vercel ✓")));
  });
});
