import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { TaskOrigin } from "@repo/domain/domain";
import type { RunContext } from "./define.ts";
import { freshSave, hire } from "../test-support/save.ts";
import { BET, HANDOFF, answerText, openBet, runAs } from "../test-support/tools.ts";
import * as store from "../store/store.ts";

freshSave();

describe("team tools", () => {
  it("turns a hire away at the seat cap as an answer, not a fault", async (t) => {
    const logged = t.mock.method(console, "error");
    const { ctx } = runAs("mae");
    store.setMaxAgents(2);
    assert.match(
      await answerText(ctx, "hire", { role: "engineer", title: "Engineer" }),
      /Couldn't hire: the office is at its 2-seat cap/u,
    );
    assert.equal(store.listEmployees().length, 2);
    assert.equal(logged.mock.callCount(), 0);
  });

  for (const { cap, field } of [
    { cap: 40, field: "name" },
    { cap: 60, field: "title" },
    { cap: 600, field: "persona" },
  ]) {
    it(`refuses a hire whose ${field} is too long for every brief`, async () => {
      const { ctx } = runAs("mae");
      const newHire = { name: "Mara", persona: "ships", role: "designer", title: "Designer" };
      const hireWith = (text: string) => answerText(ctx, "hire", { ...newHire, [field]: text });
      await assert.rejects(hireWith("x".repeat(cap + 1)), (error: Error) =>
        error.message.includes(`at ${field}`),
      );
      assert.equal(store.listEmployees().length, 2);
      assert.match(await hireWith("x".repeat(cap)), /Hired/u);
    });
  }

  it("refuses a delegated title too long for the lead's brief", async () => {
    const { ctx } = runAs("mae");
    const delegate = (title: string) => answerText(ctx, "delegate", { ...HANDOFF, title });
    await assert.rejects(delegate("x".repeat(81)), /at title/u);
    assert.deepEqual(store.listOpenTasks(), []);
    assert.match(await delegate("x".repeat(80)), /Delegated/u);
  });

  it("hands the founder an action, and says when a second ask of the run went nowhere", async () => {
    const { ctx, asked } = runAs("priya");

    const card = await answerText(ctx, "ask_boss", {
      action: "Post the launch thread",
      instructions: "Post it on r/SideProject and send me its URL.",
    });

    const second = await answerText(ctx, "ask_boss", { question: "Ship it?" });
    assert.ok(card.includes("action card"));
    assert.ok(second.includes("The founder was not asked"));
    assert.deepEqual(asked, [
      {
        action: "Post the launch thread",
        draft: null,
        instructions: "Post it on r/SideProject and send me its URL.",
        type: "action",
      },
    ]);
  });

  for (const draft of [null, "", "  "]) {
    it(`takes a draft of ${JSON.stringify(draft)} as none`, async () => {
      const { ctx, asked } = runAs("priya");
      await answerText(ctx, "ask_boss", {
        action: "Buy acme.dev",
        draft,
        instructions: "...",
      });
      assert.equal(asked.length, 1);
      assert.partialDeepStrictEqual(asked, [{ draft: null, type: "action" }]);
    });
  }

  it("delegates to a teammate by role, against the run's bet", async () => {
    const { ctx, assigned } = runAs("mae");
    await answerText(ctx, "open_bet", BET);
    const [bet] = store.listBets();
    const working = { ...ctx, run: { ...ctx.run, betId: bet?.id ?? null } };

    const answer = await answerText(working, "delegate", {
      description: "write it",
      role: "engineer",
      title: "Draft the post",
    });

    assert.ok(answer.includes("Delegated"));
    const [task] = store.listOpenTasks();
    assert.partialDeepStrictEqual(task, {
      assigneeId: "priya",
      betId: bet?.id,
      origin: "delegated",
      productId: bet?.productId,
    });
    assert.deepEqual(assigned, [task?.id]);
  });

  it("fans same-role work out across the teammates who have the least of it", async () => {
    const { ctx } = runAs("mae", [hire("Sam"), hire("Ana")]);

    for (const title of ["Page A", "Page B", "Page C", "Page D"]) {
      await answerText(ctx, "delegate", { ...HANDOFF, title });
    }

    const holders = new Map(store.listOpenTasks().map((t) => [t.title, t.assigneeId]));
    assert.deepEqual(
      ["Page A", "Page B", "Page C", "Page D"].map((t) => holders.get(t)),
      ["priya", "sam", "ana", "priya"],
    );
  });

  it("delegates past a teammate whose runner cannot start the work", async () => {
    const { ctx } = runAs("mae", [hire("Ana", "Engineer", "codex")]);

    const resting: RunContext = {
      ...ctx,
      runners: {
        ...ctx.runners,
        restingRunner: (r) => (r === "claude" ? Date.now() + 60_000 : null),
      },
    };

    assert.match(await answerText(resting, "delegate", HANDOFF), /to Ana/u);

    const signedOut: RunContext = {
      ...ctx,
      runners: { ...ctx.runners, signedIn: (r) => r !== "claude" },
    };

    assert.match(await answerText(signedOut, "delegate", HANDOFF), /to Ana/u);
    const nobody: RunContext = { ...ctx, runners: { ...ctx.runners, signedIn: () => false } };
    assert.match(await answerText(nobody, "delegate", HANDOFF), /to Priya/u);
  });

  it("refuses work a bet's runs in flight would already spend", async () => {
    const { ctx } = runAs("mae");
    const bet = await openBet(ctx);
    store.recordBetSpend(bet.id, 2);
    const named = { ...HANDOFF, bet: bet.id };
    assert.match(await answerText(ctx, "delegate", named), /Delegated/u);
    assert.match(
      await answerText(ctx, "delegate", named),
      /no room for another run: \$2\.00 of \$3\.00 spent and 1 in flight/u,
    );
    assert.equal(store.listOpenTasks().length, 1);
  });

  it("gives a bet that stopped taking work nothing more, even from its own run", async () => {
    const { ctx } = runAs("mae");
    const bet = await openBet(ctx);
    const settling = { ...ctx, run: { ...ctx.run, betId: bet.id, productId: bet.productId } };
    store.recordBetSpend(bet.id, 3);
    assert.match(await answerText(settling, "delegate", HANDOFF), /is spent out/u);
    store.measureBet(bet.id, 0);
    assert.match(await answerText(settling, "delegate", HANDOFF), /its clock is running/u);
    assert.deepEqual(store.listOpenTasks(), []);
  });

  it("needs a bet named to put a bet's run to work on another product", async () => {
    const { ctx } = runAs("mae");
    const bet = await openBet(ctx);
    const side = store.createProduct({ description: "a side project", name: "Side" });
    const working = { ...ctx, run: { ...ctx.run, betId: bet.id } };
    const elsewhere = { ...HANDOFF, product: side.id };
    const refused = await answerText(working, "delegate", elsewhere);
    assert.ok(refused.includes(`Name a bet on ${side.id}`));
    assert.match(await answerText(ctx, "delegate", elsewhere), /Delegated/u);
    assert.equal(store.listOpenTasks().length, 1);
    assert.partialDeepStrictEqual(store.listOpenTasks(), [{ betId: null, productId: side.id }]);
  });

  it("makes a proposal delegate against the bet it opened, never unfunded", async (t) => {
    const logged = t.mock.method(console, "error");
    const { ctx } = runAs("mae");
    const proposing: RunContext = { ...ctx, run: { ...ctx.run, origin: "propose" } };
    assert.match(await answerText(proposing, "delegate", HANDOFF), /open_bet first/u);
    assert.equal(logged.mock.callCount(), 0);
    assert.deepEqual(store.listOpenTasks(), []);
    const bet = await openBet(proposing);
    const named = { ...HANDOFF, bet: bet.id };
    assert.match(await answerText(proposing, "delegate", named), /Delegated/u);
    assert.equal(store.listOpenTasks().length, 1);
    assert.partialDeepStrictEqual(store.listOpenTasks(), [{ betId: bet.id, origin: "delegated" }]);
  });

  for (const origin of ["founder", "routine", "delegated"] satisfies TaskOrigin[]) {
    it(`lets a ${origin} run delegate work no bet pays for`, async () => {
      const { ctx } = runAs("mae");
      const unfunded: RunContext = { ...ctx, run: { ...ctx.run, origin } };
      assert.match(await answerText(unfunded, "delegate", HANDOFF), /Delegated/u);
      assert.equal(store.listOpenTasks().length, 1);
      assert.partialDeepStrictEqual(store.listOpenTasks(), [{ betId: null, origin: "delegated" }]);
    });
  }

  it("tells the lead which of a released teammate's open work is now theirs, and what was dropped", async () => {
    const { ctx } = runAs("mae");
    await answerText(ctx, "delegate", HANDOFF);
    const bet = await openBet(ctx);

    const ask = store.createTask({
      assigneeId: "priya",
      betId: bet.id,
      origin: "work",
      title: "Ask",
    });

    store.claimTask(ask.id, "priya");
    store.lockTaskForRun(ask.id, "run-1");
    store.settleTask(ask.id, "run-1", {
      ask: { question: "Ship it?", type: "question" },
      kind: "blocked",
      summary: null,
    });
    const answer = await answerText(ctx, "release", { slug: "priya" });
    assert.ok(answer.includes("Their open work is yours now: 1 task,"));
    assert.ok(answer.includes("Dropped 1 task of theirs"));
    assert.equal(store.openTasksFor("mae").length, 1);
    assert.partialDeepStrictEqual(store.openTasksFor("mae"), [{ id: ask.id }]);
  });

  it("names no inherited work when the teammate left none", async () => {
    const { ctx } = runAs("mae");
    const answer = await answerText(ctx, "release", { slug: "priya" });
    assert.ok(!answer.includes("open work"));
    assert.ok(answer.includes("Released Priya."));
  });
});

describe("message_team's receipts", () => {
  it("posts the receipts it finds and names the ones it cannot", async () => {
    const { ctx } = runAs("mae");
    const library = path.join(ctx.company.workspaceDir, "library");
    mkdirSync(library, { recursive: true });
    writeFileSync(path.join(library, "brand.md"), "# Acme");
    writeFileSync(path.join(ctx.company.workspaceDir, "index.html"), "<h1>hi</h1>");

    const answer = await answerText(ctx, "message_team", {
      refs: [
        "https://acme.vercel.app",
        "library/brand.md",
        "index.html",
        "../COMPANY.md",
        "library/missing.md",
      ],
      text: "Shipped the landing page",
    });

    assert.equal(
      store.recentTeamMessages(1)[0]?.text,
      "Shipped the landing page (https://acme.vercel.app · library/brand.md · index.html)",
    );
    assert.match(answer, /without \.\.\/COMPANY\.md, library\/missing\.md/u);
  });
});
