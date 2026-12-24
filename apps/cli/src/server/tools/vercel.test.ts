import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BadRequestError } from "@repo/domain/errors";
import type { DeployRequest } from "../vercel/deploy.ts";
import type { AttachResult } from "../vercel/domains.ts";
import type { DatabaseResult } from "../neon/neon.ts";
import type { EnvRequest, EnvResult } from "../vercel/env.ts";
import type { RunContext } from "./define.ts";
import {
  BOUND_ACTION,
  DEPLOYED,
  TOKEN,
  VERCEL,
  answerText,
  connectVercel,
  deployingRun,
  runAs,
} from "../test-support/tools.ts";
import { freshSave } from "../test-support/save.ts";
import { noteConnected } from "../stripe-projects/connected.ts";
import * as store from "../store/store.ts";
import { callTool } from "./index.ts";

const root = freshSave();

const NEW_ACTION = "deploy acme to production on a new Vercel project named acme";

const SCRIPT_NOTE =
  "\nWeb Analytics is on and a file here names its script, which is no proof that a page loads it: check that every page of Acme does, or its visits go uncounted.";

const NEW_PROJECT = { projectId: "prj_new", projectName: "acme", teamId: null };

const SIGNED_OUT = {
  renewVercelToken: () => Promise.resolve({ kind: "signed-out" }),
  takesVercelToken: () => Promise.resolve(false),
} satisfies Partial<RunContext>;

const makingProject = (ctx: RunContext) => {
  const made: string[] = [];

  const making: RunContext = {
    ...ctx,
    makeVercelProject: ({ id }) => {
      made.push(id);

      return Promise.resolve({ binding: NEW_PROJECT, kind: "made", token: "new-token" });
    },
  };

  return { ctx: making, made };
};

describe("deploy", () => {
  it("holds the first call for the founder's sign-off on the product and the project it lands in", async () => {
    connectVercel(root);
    const { ctx, asked, deploys } = deployingRun(DEPLOYED);
    store.setProductVercel("acme", VERCEL);
    assert.deepEqual(await callTool(ctx, "deploy", {}), {
      kind: "held",
      text: `Held for the founder's sign-off on "${BOUND_ACTION}". End your turn: the task resumes on their answer, and calling the tool again then runs it.`,
    });
    assert.deepEqual(asked, [{ command: BOUND_ACTION, rule: "deploy", type: "approval" }]);
    assert.deepEqual(deploys, []);
  });

  it("deploys once signed off, into the product's project, and spends the sign-off", async () => {
    connectVercel(root);
    const { ctx, deploys } = deployingRun(DEPLOYED);
    const product = store.setProductVercel("acme", VERCEL);
    store.grantApproval(ctx.run.taskId, BOUND_ACTION);

    assert.equal(
      await answerText(ctx, "deploy", {}),
      `Deployed Acme to production: https://acme-1.vercel.app${SCRIPT_NOTE}`,
    );
    assert.deepEqual(deploys, [
      {
        binding: VERCEL,
        cwd: product.workspaceDir,
        token: TOKEN,
        unshippable: [{ kind: "held", name: "VERCEL/acme", value: TOKEN }],
      },
    ]);
    assert.match(await answerText(ctx, "deploy", {}), /Held for the founder's sign-off/u);
    assert.equal(deploys.length, 1);
  });

  it("leads with the production domain, since the deployment's own URL sits behind Vercel's login", async () => {
    connectVercel(root);
    const { ctx } = deployingRun({ ...DEPLOYED, alias: "https://acme.vercel.app" });
    store.setProductVercel("acme", VERCEL);
    store.grantApproval(ctx.run.taskId, BOUND_ACTION);

    assert.equal(
      await answerText(ctx, "deploy", {}),
      `Deployed Acme to production: https://acme.vercel.app (this deployment: https://acme-1.vercel.app)${SCRIPT_NOTE}`,
    );
  });

  it("makes a product with no project one of its own, once signed off, and deploys there", async () => {
    connectVercel(root);
    const { asked, deploys, ...run } = deployingRun(DEPLOYED);
    const { ctx, made } = makingProject(run.ctx);
    const held = await answerText(ctx, "deploy", {});
    assert.ok(held.includes(`sign-off on "${NEW_ACTION}"`));
    assert.deepEqual(asked, [{ command: NEW_ACTION, rule: "deploy", type: "approval" }]);
    assert.deepEqual(made, []);
    store.grantApproval(ctx.run.taskId, NEW_ACTION);

    assert.equal(
      await answerText(ctx, "deploy", {}),
      `Deployed Acme to production: https://acme-1.vercel.app\nAcme now has its own Vercel project, acme.${SCRIPT_NOTE}`,
    );
    assert.deepEqual(made, ["acme"]);
    assert.partialDeepStrictEqual(deploys, [{ binding: NEW_PROJECT, token: "new-token" }]);
  });

  for (const [visitors, said] of [
    [{ kind: "script-found" }, /no proof that a page loads it/u],
    [{ kind: "no-script" }, /no file here names Vercel's analytics script/u],
    [{ kind: "off", reason: "Not authorized" }, /for acme-site \(Not authorized\)[^\n]*ask_boss/u],
  ] as const) {
    it(`says what a live deploy knows of its visitors: ${visitors.kind}`, async () => {
      connectVercel(root);
      const { ctx } = deployingRun({ ...DEPLOYED, visitors });
      store.setProductVercel("acme", VERCEL);
      store.grantApproval(ctx.run.taskId, BOUND_ACTION);
      const answer = await answerText(ctx, "deploy", {});
      assert.match(answer, /^Deployed Acme to production/u);
      assert.match(answer, said);
    });
  }

  it("says which project a failed first deploy made, since the next lands there", async () => {
    connectVercel(root);
    const reason = 'Vercel\'s build failed: Command "npm run build" exited with 1.';
    const { ctx } = makingProject(deployingRun({ kind: "failed", reason }).ctx);
    store.grantApproval(ctx.run.taskId, NEW_ACTION);

    assert.equal(
      await answerText(ctx, "deploy", {}),
      `The deploy of Acme failed: ${reason}\nAcme now has its own Vercel project, acme.`,
    );
  });

  it("deploys nothing when no project could be made, in Stripe's words", async () => {
    connectVercel(root);
    const { ctx, deploys } = deployingRun(DEPLOYED);
    store.grantApproval(ctx.run.taskId, NEW_ACTION);

    assert.equal(
      await answerText(
        {
          ...ctx,
          makeVercelProject: () => Promise.resolve({ kind: "failed", reason: "Vercel is down" }),
        },
        "deploy",
        {},
      ),
      "Nothing was deployed: Acme got no Vercel project (Vercel is down).",
    );
    assert.deepEqual(deploys, []);
  });

  it("deploys only its run's own product, the folder a signed run has to itself", async () => {
    connectVercel(root);
    const { ctx, asked, deploys } = deployingRun(DEPLOYED);
    const side = store.createProduct({ description: "a side project", name: "Side" });
    store.grantApproval(
      ctx.run.taskId,
      `deploy ${side.id} to production on a new Vercel project named ${side.id}`,
    );

    await assert.rejects(
      answerText(ctx, "deploy", { product: side.id }),
      /Unrecognized key: "product"/u,
    );
    assert.deepEqual(asked, []);
    assert.deepEqual(deploys, []);
  });

  it("deploys nothing from a run on no product", async () => {
    connectVercel(root);
    const { ctx, asked, deploys } = deployingRun(DEPLOYED);
    const companyRun: RunContext = { ...ctx, run: { ...ctx.run, productId: null } };
    store.grantApproval(ctx.run.taskId, BOUND_ACTION);
    store.setProductVercel("acme", VERCEL);

    assert.equal(
      await answerText(companyRun, "deploy", {}),
      "Your run is on no product, so it has no folder to deploy: a deploy ships the folder of the run's own product, which that run builds and checks right before the call. Hand the deploy to a teammate on the product with delegate.",
    );
    assert.deepEqual(asked, []);
    assert.deepEqual(deploys, []);
  });

  it("refuses a folder holding a key set_env set before the founder is asked to sign off", async () => {
    connectVercel(root);
    const { ctx, asked, deploys } = deployingRun(DEPLOYED);
    const product = store.setProductVercel("acme", VERCEL);
    const key = "sk-proj-acme-runtime";
    connectVercel(root, { [`ENV/${product.id}/${VERCEL.projectId}/OPENAI_API_KEY`]: key });
    writeFileSync(path.join(product.workspaceDir, "ai.js"), `const key = "${key}";`);

    assert.equal(
      await answerText(ctx, "deploy", {}),
      "Nothing was deployed: ai.js holds the value set_env set as OPENAI_API_KEY on acme, and a deploy would publish it. Take it out of the folder, read it from process.env.OPENAI_API_KEY instead, then deploy again.",
    );
    assert.deepEqual(asked, []);
    assert.deepEqual(deploys, []);
  });

  it("refuses a folder holding a key IdleBiz itself uses, before the founder is asked", async () => {
    const { ctx, asked, deploys } = deployingRun(DEPLOYED);
    const product = store.setProductVercel("acme", VERCEL);
    connectVercel(root, { STRIPE_SECRET_KEY: "sk_live_founders_own" });
    writeFileSync(path.join(product.workspaceDir, "pay.js"), 'const key = "sk_live_founders_own";');

    const answer = await answerText(ctx, "deploy", {});

    assert.ok(answer.includes("pay.js holds IdleBiz's own STRIPE_SECRET_KEY"));
    assert.ok(!answer.includes("sk_live_founders_own"));
    assert.deepEqual(asked, []);
    assert.deepEqual(deploys, []);
  });

  it("asks for Vercel, not a sign-off, while no key is saved", async () => {
    const { ctx, asked, deploys } = deployingRun(DEPLOYED);
    assert.match(await answerText(ctx, "deploy", {}), /Vercel is not connected/u);
    assert.deepEqual(asked, [
      { integration: "vercel", reason: "to deploy Acme", type: "integration" },
    ]);
    assert.deepEqual(deploys, []);
  });

  it("deploys with another token once Vercel turns the saved one away", async () => {
    connectVercel(root);
    const { ctx, asked, deploys } = deployingRun(DEPLOYED);
    store.setProductVercel("acme", VERCEL);
    store.grantApproval(ctx.run.taskId, BOUND_ACTION);
    const spent: (string | null)[] = [];

    const renewing: RunContext = {
      ...ctx,
      renewVercelToken: (_product, token) => {
        spent.push(token);

        return Promise.resolve({ kind: "renewed", token: "another-token" });
      },
      takesVercelToken: () => Promise.resolve(false),
    };

    assert.match(await answerText(renewing, "deploy", {}), /Deployed Acme/u);
    assert.deepEqual(spent, [TOKEN]);
    assert.deepEqual(
      deploys.map(({ token }) => token),
      ["another-token"],
    );
    assert.deepEqual(asked, []);
  });

  it("asks for Vercel anew, and spends no sign-off, once Stripe signed IdleBiz out of it", async () => {
    connectVercel(root);
    const run = deployingRun(DEPLOYED);
    store.setProductVercel("acme", VERCEL);
    store.grantApproval(run.ctx.run.taskId, BOUND_ACTION);

    assert.equal(
      await answerText({ ...run.ctx, ...SIGNED_OUT }, "deploy", {}),
      "Stripe signed IdleBiz out of the founder's Vercel account. They have a card waiting to connect it again. Continue with what you can — this task resumes automatically once they connect it.",
    );
    assert.deepEqual(run.asked, [
      {
        integration: "vercel",
        reason: "to connect it again: Stripe signed IdleBiz out while deploying Acme",
        type: "integration",
      },
    ]);
    assert.deepEqual(run.deploys, []);
    assert.match(await answerText(run.ctx, "deploy", {}), /Deployed Acme/u);
  });

  it("spends no sign-off while Vercel cannot be asked about the token", async (t) => {
    const logged = t.mock.method(console, "error");
    connectVercel(root);
    const run = deployingRun(DEPLOYED);
    store.setProductVercel("acme", VERCEL);
    store.grantApproval(run.ctx.run.taskId, BOUND_ACTION);

    const ctx: RunContext = {
      ...run.ctx,
      takesVercelToken: () => Promise.reject(new TypeError("fetch failed")),
    };

    assert.equal(
      await answerText(ctx, "deploy", {}),
      "Vercel could not be asked whether IdleBiz's token still works (fetch failed); try again.",
    );
    assert.deepEqual(run.asked, []);
    assert.equal(logged.mock.callCount(), 0);
    assert.match(await answerText(run.ctx, "deploy", {}), /Deployed Acme/u);
  });
});

const OPENAI = { name: "OPENAI_API_KEY", value: "sk-proj-acme-runtime" };

const SET: EnvResult = { ok: true };

const settingRun = (result: EnvResult = SET) => {
  const run = runAs("priya");
  const sets: EnvRequest[] = [];

  const ctx: RunContext = {
    ...run.ctx,
    takesVercelToken: () => Promise.resolve(true),
    run: { ...run.ctx.run, productId: "acme" },
    setEnv: (req) => {
      sets.push(req);

      return Promise.resolve(result);
    },
  };

  return { ...run, ctx, sets };
};

describe("set_env", () => {
  it("refuses to set a key IdleBiz itself uses, naming only the key", async () => {
    connectVercel(root, { STRIPE_SECRET_KEY: "sk_live_founders_own" });
    const { ctx, sets } = settingRun();
    store.setProductVercel("acme", VERCEL);

    const answer = await answerText(ctx, "set_env", {
      name: "STRIPE_KEY",
      value: "sk_live_founders_own",
    });

    assert.ok(answer.includes("that value is IdleBiz's own STRIPE_SECRET_KEY"));
    assert.ok(!answer.includes("sk_live_founders_own"));
    assert.deepEqual(sets, []);
  });

  for (const value of ["sk_live_foundersUnrestricted1", "sk_test_foundersUnrestricted1"]) {
    it(`refuses a Stripe secret key IdleBiz does not hold: ${value}`, async () => {
      connectVercel(root);
      const { ctx, sets } = settingRun();
      store.setProductVercel("acme", VERCEL);

      const answer = await answerText(ctx, "set_env", { name: "STRIPE_KEY", value });

      assert.equal(
        answer,
        "STRIPE_KEY was not set: that value is a Stripe secret key (sk_), which can charge, refund and pay out on the founder's whole account, and no product holds one. Charging is create_payment_link's; a product that reads Stripe itself gets a restricted key (rk_) from the founder, granted only what it reads (see \"Checking who paid\").",
      );
      assert.ok(!answer.includes(value));
      assert.deepEqual(sets, []);
    });
  }

  it("sets a restricted Stripe key the founder made for the product", async () => {
    connectVercel(root);
    const { ctx, sets } = settingRun();
    store.setProductVercel("acme", VERCEL);

    assert.match(
      await answerText(ctx, "set_env", {
        name: "STRIPE_CHECKOUT_READ_KEY",
        value: "rk_live_checkoutReadOnly1",
      }),
      /Set STRIPE_CHECKOUT_READ_KEY on Acme's Vercel project/u,
    );
    assert.deepEqual(
      sets.map(({ value }) => value),
      ["rk_live_checkoutReadOnly1"],
    );
  });

  it("sets a publishable key under a public name, and lets a deploy ship a file holding it", async () => {
    connectVercel(root);
    const { ctx, sets } = settingRun();
    const product = store.setProductVercel("acme", VERCEL);
    const publishable = "pk_live_acmePublishable1";

    assert.equal(
      await answerText(ctx, "set_env", {
        name: "NEXT_PUBLIC_STRIPE_KEY",
        value: publishable,
      }),
      "Set NEXT_PUBLIC_STRIPE_KEY on Acme's Vercel project acme-site, for production and preview. It takes effect on the next deploy, built into the page for every visitor to read only by a framework that reads the NEXT_PUBLIC_ prefix: Next.js as process.env.NEXT_PUBLIC_…, Vite as import.meta.env.VITE_…, SvelteKit and Astro a PUBLIC_ name. Under any other framework it stays server-only, read as process.env.NEXT_PUBLIC_STRIPE_KEY, and no deploy refuses a file that holds it.",
    );
    assert.deepEqual(
      sets.map(({ name }) => name),
      ["NEXT_PUBLIC_STRIPE_KEY"],
    );

    writeFileSync(path.join(product.workspaceDir, "pay.js"), `const pk = "${publishable}";`);
    const deploys: DeployRequest[] = [];

    const deploying: RunContext = {
      ...ctx,
      deploy: (req) => {
        deploys.push(req);

        return Promise.resolve(DEPLOYED);
      },
    };

    store.grantApproval(ctx.run.taskId, BOUND_ACTION);

    assert.match(await answerText(deploying, "deploy", {}), /Deployed Acme/u);
    assert.deepEqual(deploys[0]?.unshippable, [
      { kind: "held", name: "VERCEL/acme", value: TOKEN },
    ]);
  });

  it("refuses a secret under a public name, pointing at a server-only one", async () => {
    connectVercel(root);
    const { ctx, sets } = settingRun();
    store.setProductVercel("acme", VERCEL);

    const answer = await answerText(ctx, "set_env", {
      name: "VITE_STRIPE_KEY",
      value: "rk_live_checkoutReadOnly1",
    });

    assert.equal(
      answer,
      "VITE_STRIPE_KEY was not set: that value looks like a Stripe secret or restricted key, and a VITE_ name is built into the page, where every visitor reads it. Set it under a server-only name, one without that prefix, which only server code reads as process.env.NAME; a public name is only for what any visitor may see, such as a Stripe publishable key (pk_).",
    );
    assert.deepEqual(sets, []);
    assert.deepEqual(store.recentTeamMessages(), []);
  });

  it("answers a Stripe secret key under a public name as the secret key it is", async () => {
    connectVercel(root);
    const { ctx, sets } = settingRun();
    store.setProductVercel("acme", VERCEL);

    assert.match(
      await answerText(ctx, "set_env", {
        name: "NEXT_PUBLIC_STRIPE_KEY",
        value: "sk_live_foundersUnrestricted1",
      }),
      /that value is a Stripe secret key \(sk_\)/u,
    );
    assert.deepEqual(sets, []);
  });

  for (const value of ["opaqueServerOnly1234", "Bearer opaqueServerOnly1234", "ServerOnly1234"]) {
    it(`refuses a public name over a value kept under a server-only one: ${value}`, async () => {
      connectVercel(root);
      const { ctx, sets } = settingRun();
      store.setProductVercel("acme", VERCEL);
      await answerText(ctx, "set_env", { name: "DB_KEY", value: "opaqueServerOnly1234" });

      const answer = await answerText(ctx, "set_env", { name: "NEXT_PUBLIC_DB_KEY", value });

      assert.equal(
        answer,
        "NEXT_PUBLIC_DB_KEY was not set: that value is the one set_env keeps as DB_KEY on acme, server-only, and a NEXT_PUBLIC_ name would build it into the page, where every visitor reads it. Server code reads it as process.env.DB_KEY; a public name is only for what any visitor may see, such as a Stripe publishable key (pk_).",
      );
      assert.ok(!answer.includes(value));
      assert.deepEqual(
        sets.map(({ name }) => name),
        ["DB_KEY"],
      );
      assert.deepEqual(
        store.recentTeamMessages().map(({ text }) => text),
        ["🔑 set DB_KEY on Acme"],
      );
    });
  }

  it("sets the variable on the run's product's project with the product's token, unsigned, and says when it takes effect", async () => {
    connectVercel(root);
    const { ctx, asked, sets } = settingRun();
    store.setProductVercel("acme", VERCEL);

    const answer = await answerText(ctx, "set_env", OPENAI);
    assert.equal(
      answer,
      "Set OPENAI_API_KEY on Acme's Vercel project acme-site, for production and preview. It takes effect on the next deploy; server code reads it as process.env.OPENAI_API_KEY. Never write its value into a file: deploy refuses a folder that holds it.",
    );
    assert.deepEqual(sets, [
      {
        binding: VERCEL,
        name: "OPENAI_API_KEY",
        replaces: false,
        token: TOKEN,
        value: OPENAI.value,
      },
    ]);
    assert.deepEqual(asked, []);
    assert.deepEqual(
      store.recentTeamMessages().map(({ text }) => text),
      ["🔑 set OPENAI_API_KEY on Acme"],
    );
  });

  it("keeps the value in the vault, out of the save, and hands it to the next deploy to refuse", async () => {
    connectVercel(root);
    const { ctx } = settingRun();
    store.setProductVercel("acme", VERCEL);
    await answerText(ctx, "set_env", OPENAI);
    const deploys: DeployRequest[] = [];

    const deploying: RunContext = {
      ...ctx,
      deploy: (req) => {
        deploys.push(req);

        return Promise.resolve(DEPLOYED);
      },
    };

    store.grantApproval(ctx.run.taskId, BOUND_ACTION);

    await answerText(deploying, "deploy", {});
    assert.deepEqual(deploys[0]?.unshippable, [
      { ...OPENAI, kind: "env", product: "acme" },
      { kind: "held", name: "VERCEL/acme", value: TOKEN },
    ]);

    const saved = readdirSync(root, { recursive: true, withFileTypes: true }).filter(
      (entry) => entry.isFile() && entry.name !== "vault.json",
    );

    assert.ok(saved.length > 0);

    for (const entry of saved) {
      assert.ok(
        !readFileSync(path.join(entry.parentPath, entry.name), "utf-8").includes(OPENAI.value),
      );
    }
  });

  it("replaces only a name the team set, and keeps nothing Vercel turned down", async () => {
    connectVercel(root);

    const refused = settingRun({
      error: "Vercel turned it down (403): A variable with this name already exists",
      ok: false,
    });

    store.setProductVercel("acme", VERCEL);

    assert.equal(
      await answerText(refused.ctx, "set_env", OPENAI),
      "OPENAI_API_KEY was not set on Acme: Vercel turned it down (403): A variable with this name already exists\nset_env only replaces a variable the team set: if acme-site already has OPENAI_API_KEY, it is the founder's, so hand them an ask_boss action to change it.",
    );
    assert.deepEqual(store.recentTeamMessages(), []);

    const sets: EnvRequest[] = [];

    const ctx: RunContext = {
      ...refused.ctx,
      setEnv: (req) => {
        sets.push(req);

        return Promise.resolve(SET);
      },
    };

    await answerText(ctx, "set_env", OPENAI);
    await answerText(ctx, "set_env", { ...OPENAI, value: "sk-proj-acme-rotated" });
    assert.deepEqual(
      [...refused.sets, ...sets].map((req) => req.replaces),
      [false, false, true],
    );
  });

  it("replaces a name only on the project the team set it on, never on one the product is rebound to", async () => {
    connectVercel(root);
    const { ctx, sets } = settingRun();
    store.setProductVercel("acme", VERCEL);
    await answerText(ctx, "set_env", OPENAI);

    const founders = { projectId: "prj_live", projectName: "founder-live", teamId: null };
    store.setProductVercel("acme", founders);
    await answerText(ctx, "set_env", { ...OPENAI, value: "sk-proj-acme-rotated" });
    store.setProductVercel("acme", VERCEL);
    await answerText(ctx, "set_env", { ...OPENAI, value: "sk-proj-acme-rotated" });

    assert.deepEqual(
      sets.map(({ binding, replaces }) => [binding.projectId, replaces]),
      [
        ["prj_1", false],
        ["prj_live", false],
        ["prj_1", true],
      ],
    );
  });

  it("sends the value without the whitespace a paste carries", async () => {
    connectVercel(root);
    const { ctx, sets } = settingRun();
    store.setProductVercel("acme", VERCEL);

    await answerText(ctx, "set_env", { ...OPENAI, value: ` ${OPENAI.value}\n` });
    assert.equal(sets[0]?.value, OPENAI.value);
  });

  it("tells a run whose product has no project yet to deploy first", async () => {
    connectVercel(root);
    const { ctx, sets } = settingRun();

    assert.equal(
      await answerText(ctx, "set_env", OPENAI),
      "Acme has no Vercel project yet: deploy it first, which makes one, then set OPENAI_API_KEY.",
    );
    assert.deepEqual(sets, []);
  });

  it("asks for Vercel while no key is saved", async () => {
    const { ctx, asked, sets } = settingRun();
    store.setProductVercel("acme", VERCEL);

    assert.match(await answerText(ctx, "set_env", OPENAI), /Vercel is not connected/u);
    assert.deepEqual(asked, [
      {
        integration: "vercel",
        reason: "to set OPENAI_API_KEY on Acme",
        type: "integration",
      },
    ]);
    assert.deepEqual(sets, []);
  });

  it("sets nothing once Stripe signed IdleBiz out of Vercel", async () => {
    connectVercel(root);
    const run = settingRun();
    store.setProductVercel("acme", VERCEL);

    await answerText({ ...run.ctx, ...SIGNED_OUT }, "set_env", OPENAI);

    assert.partialDeepStrictEqual(run.asked, [{ integration: "vercel", type: "integration" }]);
    assert.deepEqual(run.sets, []);
  });

  it("refuses a name Vercel keeps as the caller's error", async () => {
    connectVercel(root);
    const { ctx, sets } = settingRun();
    store.setProductVercel("acme", VERCEL);

    for (const name of ["VERCEL_URL", "NODE_ENV", "openai_key"]) {
      await assert.rejects(answerText(ctx, "set_env", { ...OPENAI, name }), BadRequestError);
    }

    assert.deepEqual(sets, []);
  });
});

const VERIFIED: AttachResult = { kind: "verified" };

const domainRun = (attached: AttachResult = VERIFIED) => {
  const run = runAs("priya");
  const attaches: string[] = [];
  const offers: string[] = [];

  const ctx: RunContext = {
    ...run.ctx,
    attachDomain: (_binding, _token, domain) => {
      attaches.push(domain);

      return Promise.resolve(attached);
    },
    takesVercelToken: () => Promise.resolve(true),
    domainOffer: (scope, domain) => {
      offers.push(`${scope.teamId ?? "own"} ${domain}`);

      return Promise.resolve(
        domain === "acme.dev"
          ? { domain, kind: "free", priceUsd: 12, renewalUsd: 15, years: 1 }
          : { domain, kind: "taken" },
      );
    },
    run: { ...run.ctx.run, productId: "acme" },
  };

  return { ...run, attaches, ctx, offers };
};

const ATTACH_ACTION = "serve acme at acme.dev on Vercel project acme-site";

describe("find_domain", () => {
  it("prices each free domain in the product's Vercel team and says no tool buys one", async () => {
    connectVercel(root);
    const { ctx, offers } = domainRun();
    store.setProductVercel("acme", VERCEL);

    const answer = await answerText(ctx, "find_domain", { domains: ["Acme.dev", "acme.com"] });

    assert.deepEqual(offers, ["team_1 acme.dev", "team_1 acme.com"]);
    assert.ok(answer.includes("acme.dev: free, $12.00 for the first year, then $15.00 a year."));
    assert.ok(answer.includes("acme.com: taken."));
    assert.ok(answer.includes("No tool buys a domain"));
  });

  it("prices nothing before anything is deployed, which is when Vercel first gives a token", async () => {
    noteConnected("vercel");
    const { asked, ctx, offers } = domainRun();

    assert.match(
      await answerText(ctx, "find_domain", { domains: ["acme.dev"] }),
      /deploy Acme first/u,
    );
    assert.deepEqual(asked, []);
    assert.deepEqual(offers, []);
  });

  it("leaves a Vercel card while Vercel is not connected", async () => {
    const { asked, ctx, offers } = domainRun();

    await answerText(ctx, "find_domain", { domains: ["acme.dev"] });

    assert.partialDeepStrictEqual(asked, [{ integration: "vercel" }]);
    assert.deepEqual(offers, []);
  });
});

describe("attach_domain", () => {
  it("refuses a product that has never deployed", async () => {
    connectVercel(root);
    const { ctx, attaches } = domainRun();

    const answer = await answerText(ctx, "attach_domain", { domain: "acme.dev" });

    assert.ok(answer.includes("has no Vercel project yet"));
    assert.deepEqual(attaches, []);
  });

  it("holds for the founder's sign-off, as a deploy does", async () => {
    connectVercel(root);
    const { asked, attaches, ctx } = domainRun();
    store.setProductVercel("acme", VERCEL);

    await answerText(ctx, "attach_domain", { domain: "acme.dev" });

    assert.deepEqual(asked, [{ command: ATTACH_ACTION, rule: "deploy", type: "approval" }]);
    assert.deepEqual(attaches, []);
  });

  it("attaches once signed, and names the DNS record Vercel waits on", async () => {
    connectVercel(root);

    const { attaches, ctx } = domainRun({
      kind: "unverified",
      records: [
        { domain: "_vercel.acme.dev", type: "TXT", value: "vc-domain-verify=acme.dev,abc" },
      ],
    });

    store.setProductVercel("acme", VERCEL);
    store.grantApproval(ctx.run.taskId, ATTACH_ACTION);

    const answer = await answerText(ctx, "attach_domain", { domain: "acme.dev" });

    assert.deepEqual(attaches, ["acme.dev"]);
    assert.ok(answer.includes("TXT _vercel.acme.dev → vc-domain-verify=acme.dev,abc"));
  });
});

const DB_URL = "postgresql://owner:secret@ep-x-pooler.neon.tech/neondb";

const MADE: DatabaseResult = { kind: "created", url: DB_URL };

const databaseRun = (made: DatabaseResult = MADE) => {
  const run = settingRun();
  const named: string[] = [];

  const ctx: RunContext = {
    ...run.ctx,
    createDatabase: ({ id }) => {
      named.push(id);

      return Promise.resolve(made);
    },
  };

  return { ...run, ctx, named };
};

const connectNeon = () => {
  connectVercel(root);
  noteConnected("neon");
};

describe("create_database", () => {
  it("leaves a Neon card while Neon is not connected", async () => {
    connectVercel(root);

    const { asked, ctx, named } = databaseRun();
    store.setProductVercel("acme", VERCEL);

    await answerText(ctx, "create_database", {});

    assert.partialDeepStrictEqual(asked, [{ integration: "neon", type: "integration" }]);
    assert.deepEqual(named, []);
  });

  it("makes the product's database and sets its URL on Vercel, never telling the team it", async () => {
    connectNeon();

    const { ctx, named, sets } = databaseRun();
    store.setProductVercel("acme", VERCEL);

    const answer = await answerText(ctx, "create_database", {});

    assert.deepEqual(named, ["acme"]);
    assert.partialDeepStrictEqual(sets, [{ name: "DATABASE_URL", replaces: false, value: DB_URL }]);
    assert.ok(answer.includes("process.env.DATABASE_URL"));
    assert.ok(!answer.includes(DB_URL));

    const again = await answerText(ctx, "create_database", {});

    assert.ok(again.includes("already has a database"));
    assert.equal(named.length, 1);
  });

  it("makes one database for two runs that ask at once, and lets a failed one be asked for again", async () => {
    connectNeon();

    const { ctx, named } = databaseRun({ kind: "failed", reason: "Neon answered 500" });
    store.setProductVercel("acme", VERCEL);

    const [first, second] = await Promise.all([
      answerText(ctx, "create_database", {}),
      answerText(ctx, "create_database", {}),
    ]);

    assert.equal(named.length, 1);
    assert.ok(first.includes("Neon answered 500"));
    assert.ok(second.includes("already making"));

    await answerText(ctx, "create_database", {});

    assert.equal(named.length, 2);
  });

  it("refuses a product that has never deployed", async () => {
    connectNeon();

    const { ctx, named } = databaseRun();

    const answer = await answerText(ctx, "create_database", {});

    assert.ok(answer.includes("has no Vercel project yet"));
    assert.deepEqual(named, []);
  });
});
