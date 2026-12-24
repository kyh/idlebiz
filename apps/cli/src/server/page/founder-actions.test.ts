import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { zeroUsage } from "@repo/agent-driver/events";
import type { IntegrationKind, RunOutcome } from "@repo/domain/domain";
import type { JsonRecord, JsonValue } from "@repo/domain/json";
import { waitFor } from "@repo/test-support/wait-for";
import type { RunResult, RunTools } from "../agents/runner-pool.ts";
import { createScheduler } from "../scheduler.ts";
import type { EmployeeRunner } from "../scheduler.ts";
import { approvalsFile, shippedDir, taskFile } from "../paths.ts";
import * as store from "../store/store.ts";
import { unaskedIntegrations } from "../test-support/integrations.ts";
import type { ToolName } from "../tool-specs.ts";
import type { Integrations } from "../tools/define.ts";
import { foundAcme, freshSave, hire } from "../test-support/save.ts";
import { founderActions } from "./founder-actions.ts";

const root = freshSave();

const keep = (file: string, value: JsonRecord) => {
  writeFileSync(path.join(root, file), JSON.stringify(value));
};

interface Going {
  title: string;
  tools: RunTools;
  end: (result: RunResult) => void;
}

const endedOn = (outcome: RunOutcome): RunResult => ({
  instructionsDigest: null,
  outcome,
  session: null,
  summary: "",
  usage: zeroUsage(),
});

const ended: (() => void)[] = [];

afterEach(() => {
  for (const stop of ended.splice(0)) {
    stop();
  }
});

const office = (integrations: Integrations = unaskedIntegrations) => {
  const runs: Going[] = [];

  const driver: EmployeeRunner = {
    pickRunner: () => "claude",
    restingRunner: () => null,
    runTask: (_emp, _company, { title }, _onEvent, tools) => {
      const { promise, resolve } = Promise.withResolvers<RunResult>();
      runs.push({ end: resolve, title, tools });

      return promise;
    },
    runsSandboxed: () => true,
    signedIn: () => true,
  };

  const scheduler = createScheduler(driver, { hold: () => {} }, integrations);
  ended.push(() => scheduler.stop());

  return { founder: founderActions(scheduler), runs, scheduler };
};

type Office = ReturnType<typeof office>;

const newest = ({ runs }: Office) => {
  const run = runs.at(-1);

  if (run === undefined) {
    throw new Error("no run is going");
  }

  return run;
};

const endOnAsk = async (main: Office) => {
  const { end, tools } = newest(main);
  const ask = tools.asks.current();

  if (ask === null) {
    throw new Error("the run asked nothing");
  }

  end(endedOn({ ask, kind: "blocked" }));
  await waitFor(() => assert.equal(store.getEmployee("priya")?.status, "idle"));
};

const running = (main: Office) => {
  const task = store.createTask({
    assigneeId: "priya",
    origin: "founder",
    productId: "acme",
    title: "Give Acme accounts",
  });

  main.scheduler.enqueue(task.id, "priya");

  return task;
};

const asking = async (kind: IntegrationKind) => {
  const main = office();
  const task = running(main);
  await newest(main).tools.call("request_integration", { kind, reason: "Acme needs it" });

  return { main, task };
};

const waiting = () =>
  store.listOpenTasks().flatMap((t) => (t.state.kind === "blocked" ? [t.title] : []));

const bindAcme = (projectId: string) =>
  store.setProductVercel("acme", { projectId, projectName: "acme-site", teamId: null });

const holdWhop = (key: string) => {
  keep("vault.json", { WHOP_API_KEY: key });
  keep("whop-account.json", { id: "biz_acme", title: "Acme" });
};

const CONNECTIONS = [
  {
    connect: () => keep("vault.json", { NEON_API_KEY: "napi_key_0000000000000000" }),
    how: "a key",
    kind: "neon",
  },
  {
    connect: () => keep("vault.json", { STRIPE_SECRET_KEY: "sk_live_founder1234" }),
    how: "a live key",
    kind: "stripe",
  },
  {
    connect: () => {
      keep("vault.json", { PRINTFUL_TOKEN: "printful_0000000000" });
      keep("printful-store.json", { id: 7, name: "Acme" });
    },
    how: "a token",
    kind: "printful",
  },
  {
    connect: () => {
      keep("vault.json", { RESEND_API_KEY: "re_0000000000" });
      keep("email.json", { from: "hi@acme.dev", inbox: null, since: 1 });
    },
    how: "a key and an address",
    kind: "email",
  },
  {
    connect: () => keep("vault.json", { VERCEL_TOKEN: "vercel_0000000000" }),
    how: "a token",
    kind: "vercel",
  },
  { connect: () => holdWhop("whop_key_00000000000000"), how: "a key", kind: "whop" },
] as const;

const answerConnected = (main: Office, kind: IntegrationKind) => {
  if (kind === "vercel") {
    main.founder.resumeVercelAsks({ kind: "token" });
  } else {
    main.founder.resumeIntegrationAsks(kind);
  }
};

describe("an integration connected while the run that asked for it goes on", () => {
  for (const { connect, how, kind } of CONNECTIONS) {
    it(`resumes a ${kind} ask given ${how}, once its run ends`, async () => {
      foundAcme([hire("Priya")]);
      const { main } = await asking(kind);
      connect();
      answerConnected(main, kind);
      await endOnAsk(main);
      main.founder.answerWaiting();

      assert.deepEqual(waiting(), []);
      assert.equal(newest(main).title, "Continue: Give Acme accounts");
      assert.equal(main.runs.length, 2);
    });

    it(`resumes a ${kind} ask given ${how}, at the next boot`, async () => {
      foundAcme([hire("Priya")]);
      const { main } = await asking(kind);
      await endOnAsk(main);
      connect();
      store.initStore();
      const again = office();
      again.founder.answerWaiting();

      assert.deepEqual(waiting(), []);
      assert.equal(newest(again).title, "Continue: Give Acme accounts");
    });

    it(`leaves a ${kind} ask raised over what IdleBiz already held, then and at boot`, async () => {
      foundAcme([hire("Priya")]);
      connect();
      const { main } = await asking(kind);
      await endOnAsk(main);
      main.founder.answerWaiting();
      store.initStore();
      office().founder.answerWaiting();

      assert.deepEqual(waiting(), ["Give Acme accounts"]);
      assert.equal(main.runs.length, 1);
    });
  }

  it("resumes an ask to replace a key once another is saved", async () => {
    foundAcme([hire("Priya")]);
    keep("vault.json", { NEON_API_KEY: "napi_key_0000000000000000" });
    const { main } = await asking("neon");
    keep("vault.json", { NEON_API_KEY: "napi_key_1111111111111111" });
    main.founder.resumeIntegrationAsks("neon");
    await endOnAsk(main);
    main.founder.answerWaiting();

    assert.deepEqual(waiting(), []);
  });

  it("leaves a Stripe ask waiting on a live key while the one saved is in test mode", async () => {
    foundAcme([hire("Priya")]);
    const { main } = await asking("stripe");
    keep("vault.json", { STRIPE_SECRET_KEY: "sk_test_founder1234" });
    main.founder.resumeIntegrationAsks("stripe");
    await endOnAsk(main);
    main.founder.answerWaiting();

    assert.deepEqual(waiting(), ["Give Acme accounts"]);
  });

  it("resumes a Vercel ask on its own product's binding, and on no other's", async () => {
    foundAcme([hire("Priya")]);
    const side = store.createProduct({ description: "a side project", name: "Side" }).id;
    keep("vault.json", { VERCEL_TOKEN: "vercel_0000000000" });
    const { main } = await asking("vercel");
    store.setProductVercel(side, { projectId: "prj_side", projectName: "side", teamId: null });
    await endOnAsk(main);
    main.founder.answerWaiting();

    assert.deepEqual(waiting(), ["Give Acme accounts"]);

    bindAcme("prj_acme");
    main.founder.answerWaiting();

    assert.deepEqual(waiting(), []);
  });
});

interface TurnedAway {
  kind: IntegrationKind;
  tool: ToolName;
  body: JsonValue;
  hold: (which: "first" | "second") => void;
  refusing: (meanwhile: () => void) => Partial<Integrations>;
}

const VERCEL_TOKEN = "vercel_0000000000";

const TURNED_AWAY: TurnedAway[] = [
  {
    body: {},
    hold: (which) => keep("vault.json", { NEON_API_KEY: `napi_key_${which}`, VERCEL_TOKEN }),
    kind: "neon",
    refusing: (meanwhile) => ({
      checkVercelToken: () => Promise.resolve({ account: "kai", kind: "valid" }),
      createDatabase: () => {
        meanwhile();

        return Promise.resolve({ kind: "refused" });
      },
    }),
    tool: "create_database",
  },
  {
    body: {},
    hold: (which) => keep("vault.json", { VERCEL_TOKEN: `vercel_token_${which}` }),
    kind: "vercel",
    refusing: (meanwhile) => ({
      checkVercelToken: () => {
        meanwhile();

        return Promise.resolve({ kind: "refused" });
      },
    }),
    tool: "deploy",
  },
  {
    body: { amountUsd: 9, delivery: "Send the login by email.", name: "Pro plan" },
    hold: (which) => keep("vault.json", { STRIPE_SECRET_KEY: `sk_live_${which}` }),
    kind: "stripe",
    refusing: (meanwhile) => ({
      stripeAccess: () => {
        meanwhile();

        return Promise.resolve({ kind: "refused", reason: "Stripe answered 403" });
      },
    }),
    tool: "create_payment_link",
  },
  {
    body: {},
    hold: (which) => {
      keep("vault.json", { PRINTFUL_TOKEN: `printful_token_${which}` });
      keep("printful-store.json", { id: 7, name: "Acme" });
    },
    kind: "printful",
    refusing: (meanwhile) => ({
      printCatalog: () => {
        meanwhile();

        return Promise.resolve({ kind: "refused" });
      },
    }),
    tool: "printful_catalog",
  },
  {
    body: {
      amountUsd: 19,
      lessons: [{ page: "start.md", title: "Start here" }],
      name: "The guide",
    },
    hold: (which) => {
      holdWhop(`whop_key_${which}`);
      const workspace = store.getProduct("acme")?.workspaceDir ?? "";
      mkdirSync(workspace, { recursive: true });
      writeFileSync(path.join(workspace, "start.md"), "# Start here");
    },
    kind: "whop",
    refusing: (meanwhile) => ({
      whopMissing: () => {
        meanwhile();

        return Promise.resolve({ kind: "refused", reason: "Whop answered 401", status: 401 });
      },
    }),
    tool: "sell_on_whop",
  },
];

const turnedAway = async ({ body, hold, refusing, tool }: TurnedAway, meanwhile: () => void) => {
  foundAcme([hire("Priya")]);
  bindAcme("prj_acme");
  hold("first");
  const main = office({ ...unaskedIntegrations, ...refusing(meanwhile) });
  running(main);
  const { kind } = await newest(main).tools.call(tool, body);
  assert.equal(kind, "held");

  return main;
};

describe("a key its vendor turns away", () => {
  for (const vendor of TURNED_AWAY) {
    const { hold, kind } = vendor;

    it(`resumes a ${kind} ask on the one saved while the refusal was on its way`, async () => {
      const main = await turnedAway(vendor, () => hold("second"));
      await endOnAsk(main);
      main.founder.answerWaiting();

      assert.deepEqual(waiting(), []);
      assert.equal(newest(main).title, "Continue: Give Acme accounts");
    });

    it(`leaves a ${kind} ask waiting until another is saved, then and at boot`, async () => {
      const main = await turnedAway(vendor, () => {});
      await endOnAsk(main);
      main.founder.answerWaiting();
      store.initStore();
      const again = office();
      again.founder.answerWaiting();

      assert.deepEqual(waiting(), ["Give Acme accounts"]);

      hold("second");
      again.founder.answerWaiting();

      assert.deepEqual(waiting(), []);
    });
  }
});

const awaitingSignOff = () => {
  foundAcme([hire("Priya")]);
  store.setAutopilot(false);

  const task = store.createTask({
    assigneeId: "priya",
    origin: "founder",
    productId: "acme",
    title: "Ship the site",
  });

  store.claimTask(task.id, "priya");
  store.lockTaskForRun(task.id, "r1");
  store.settleTask(task.id, "r1", {
    ask: { command: "deploy acme", rule: "deploy", type: "approval" },
    kind: "blocked",
    summary: null,
  });

  return task;
};

describe("an answer main does not finish carrying", () => {
  it("runs at the next boot when main dies right after saving it", () => {
    const task = awaitingSignOff();
    store.resolveBlockedWithAnswer(task.id, "Approved.");

    store.initStore();
    const again = office();
    again.scheduler.tick();

    assert.deepEqual(
      again.runs.map((r) => r.title),
      ["Continue: Ship the site"],
    );
  });

  it("is not asked for again when main dies before closing the ask it answers", () => {
    const task = awaitingSignOff();
    const asked = readFileSync(taskFile(task.id), "utf-8");
    store.resolveBlockedWithAnswer(task.id, "Approved.");
    mkdirSync(path.dirname(taskFile(task.id)), { recursive: true });
    writeFileSync(taskFile(task.id), asked);
    rmSync(path.join(shippedDir(), task.id), { recursive: true });

    store.initStore();

    assert.deepEqual(
      store.listOpenTasks().map((t) => [t.title, t.state.kind]),
      [["Continue: Ship the site", "queued"]],
    );
  });

  it("runs with no restart when the sign-off itself cannot be written", () => {
    const task = awaitingSignOff();
    const main = office();
    writeFileSync(approvalsFile(), "[{");

    assert.throws(() => main.founder.resolveApproval(task.id, true), /will not be overwritten/u);
    main.scheduler.tick();

    assert.deepEqual(
      main.runs.map((r) => r.title),
      ["Continue: Ship the site"],
    );
  });
});
