import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { BlockedAsk } from "@repo/domain/domain";
import { founderActions } from "../server/page/founder-actions.ts";
import { closeFounderDoor } from "../server/page/founder-door.ts";
import { createPageRouter } from "../server/page/router.ts";
import * as store from "../server/store/store.ts";
import { servePage } from "../server/test-support/page.ts";
import { foundAcme, freshSave, hire } from "../server/test-support/save.ts";
import { writeDead } from "../server/test-support/store.ts";
import { fakeStripeCli, unheardConnections } from "../server/test-support/stripe-cli.ts";
import { founderShell } from "./test-support/founder-shell.ts";

const root = freshSave();
const cli = fakeStripeCli();
const enqueued: string[] = [];

servePage(
  root,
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

beforeEach(() => {
  enqueued.length = 0;
  foundAcme([hire("Mae")]);
});

const founderAt = (terminal: { typed: string } | null, piped = "") =>
  founderShell(root, { piped, typed: terminal?.typed ?? null });

const DEPLOY = "npx vercel deploy --prod";

const runningTask = () => {
  const { id } = store.createTask({
    assigneeId: "mae",
    betId: null,
    origin: "work",
    title: "Ship it",
  });

  store.claimTask(id, "mae");
  store.lockTaskForRun(id, "run-1");

  return id;
};

const heldOn = (ask: BlockedAsk) => {
  const id = runningTask();
  store.settleTask(id, "run-1", { ask, kind: "blocked", summary: null });

  return id;
};

const heldDeploy = () => heldOn({ command: DEPLOY, rule: "deploy", type: "approval" });

const stateOf = (taskId: string) => store.getTask(taskId)?.state.kind;

describe("the founder's commands", () => {
  it("tells the founder no IdleBiz runs on the save when main left no door", async () => {
    closeFounderDoor(root);
    const { run } = founderAt(null);
    await assert.rejects(run("status"), /no IdleBiz is running on /u);
  });

  it("shows the company at a glance, and what waits on the founder", async () => {
    heldDeploy();
    const { lines, run } = founderAt(null);
    await run("status");
    assert.equal(lines[0], "Acme · software · autopilot on");
    assert.equal(lines.at(-1), "1 wait on you: idlebiz inbox");
  });

  it("lists a held sign-off with the command it would run", async () => {
    const taskId = heldDeploy();
    const { lines, run } = founderAt(null);
    await run("inbox");
    assert.deepEqual(lines, [`${taskId}  Ship it\n  sign off (deploy): ${DEPLOY}`]);
  });

  it("signs off on nothing without a person at a terminal", async () => {
    const taskId = heldDeploy();
    const { run } = founderAt(null);
    await assert.rejects(run("approve", taskId), /needs you at a terminal/u);
    assert.equal(stateOf(taskId), "blocked");
    assert.deepEqual(enqueued, []);
  });

  it("signs off only once the person types the confirmation", async () => {
    const taskId = heldDeploy();
    const shrugged = founderAt({ typed: "yes" });
    await assert.rejects(shrugged.run("approve", taskId), /not signed off/u);
    assert.equal(stateOf(taskId), "blocked");
    const typed = founderAt({ typed: "approve" });
    await typed.run("approve", taskId);
    assert.equal(typed.lines.at(-1), "Signed off.");
    assert.equal(enqueued.length, 1);
    assert.equal(store.holdsApproval(enqueued[0] ?? ""), true);
  });

  it("shows a held command's hidden characters rather than obey them", async () => {
    heldOn({ command: "deploy\u001B[2K\rnothing", rule: "deploy", type: "approval" });
    const { lines, run } = founderAt(null);
    await run("inbox");
    assert.match(lines[0] ?? "", /deploy⟨U\+001B⟩\[2K⟨U\+000D⟩nothing/u);
  });

  it("answers a question by its task, then the reply", async () => {
    const taskId = heldOn({ question: "Monthly or yearly?", type: "question" });
    const { lines, run } = founderAt(null);
    await run("answer", taskId, "monthly");
    assert.deepEqual(lines, ["Answered: Continue: Ship it"]);
    assert.notEqual(stateOf(taskId), "blocked");
  });

  it("shows a step only the founder can take whole, and takes Done or Can't for it", async () => {
    const step = {
      action: "Post the launch",
      draft: "We built a thing.",
      instructions: "On r/SideProject, then send the link.",
      type: "action",
    } as const;

    const taskId = heldOn(step);
    const { lines, run } = founderAt(null);
    await run("inbox");
    assert.deepEqual(lines, [
      `${taskId}  Ship it\n  your step: Post the launch\n  On r/SideProject, then send the link.\n  draft:\n  We built a thing.`,
    ]);

    await run("done", taskId, "https://example.com/post");
    assert.match(
      store.getTask(enqueued[0] ?? "")?.description ?? "",
      /https:\/\/example\.com\/post/u,
    );

    await run("cant", heldOn(step), "no account there");
    assert.match(store.getTask(enqueued[1] ?? "")?.description ?? "", /no account there/u);
  });

  it("lists a stuck task and runs it again", async () => {
    const taskId = runningTask();
    writeDead(taskId, "the build broke");
    store.initStore();
    const { lines, run } = founderAt(null);
    await run("inbox");
    assert.deepEqual(lines, [`${taskId}  Ship it\n  stuck: the build broke`]);
    await run("retry", taskId);
    assert.deepEqual(enqueued, [taskId]);
    await assert.rejects(run("retry", "nope"), /nope is not stuck/u);
  });

  it("takes no answer for a held step: only a sign-off moves it", async () => {
    const taskId = heldDeploy();
    const { run } = founderAt(null);
    await assert.rejects(run("answer", taskId, "go ahead"), /not awaiting an answer/u);
    assert.equal(stateOf(taskId), "blocked");
    assert.deepEqual(enqueued, []);
  });

  it("lets anyone refuse a held step, a terminal or not", async () => {
    const taskId = heldDeploy();
    const { run } = founderAt(null);
    await run("deny", taskId);
    assert.equal(enqueued.length, 1);
    assert.equal(store.holdsApproval(enqueued[0] ?? ""), false);
  });

  it("refuses a sign-off on a task nothing holds", async () => {
    const { run } = founderAt({ typed: "approve" });
    await assert.rejects(run("approve", "nope"), /no sign-off waits on nope/u);
  });

  it("posts to #team as the founder, and turns autopilot off", async () => {
    const { run } = founderAt(null);
    await run("tell", "ship the landing page");
    assert.partialDeepStrictEqual(store.recentTeamMessages(1), [{ text: "ship the landing page" }]);
    await run("autopilot", "off");
    assert.equal(store.getCompany()?.autopilot, false);
  });

  it("asks for a key rather than send an empty one", async () => {
    const { run } = founderAt(null, "  \n");
    await assert.rejects(run("connect", "whop"), /no whop key/u);
  });

  it("connects an account through Stripe, saying where to approve it and the code its page shows", async () => {
    cli.refuse("init", {
      code: "BROWSER_AUTH_REQUIRED",
      details: {
        browser_url: "https://dashboard.stripe.com/sign-in",
        verification_code: "calm-blue-sky",
      },
    });
    const { lines, run } = founderAt(null);

    await run("connect", "vercel");

    assert.ok(lines.includes("Connected vercel."));

    await run("status");
    assert.ok(lines.some((line) => line.startsWith("Accounts:") && line.includes("vercel ✓")));
  });

  it("lets go of a key it holds, and names those it can when asked for another", async () => {
    const { lines, run } = founderAt(null);
    await run("disconnect", "whop");
    assert.deepEqual(lines, ["IdleBiz let go of whop."]);
    await assert.rejects(run("disconnect", "vercel"), /none of email, printful, stripe, whop/u);
  });
});
