import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { parseJson } from "@repo/domain/json";
import { tempSave } from "./test-support/save.ts";
import { keepEnvValue, unshippableEnvValues, setVercelEnv, teamSetEnv } from "./vercel-env.ts";
import { answerFetch, failFetch, interceptNetwork } from "./test-support/network.ts";

interceptNetwork();

tempSave();

const TOKEN = "vercel-token";

const REQUEST = {
  binding: { projectId: "prj_1", projectName: "acme", teamId: "team_1" },
  name: "OPENAI_API_KEY",
  replaces: true,
  token: TOKEN,
  value: "sk-proj-acme",
};

const Sent = z.object({
  key: z.string(),
  target: z.array(z.string()),
  type: z.string(),
  value: z.string(),
});

const fakeVercel = (...answers: (() => Response)[]) => {
  const calls: {
    route: string;
    query: Record<string, string>;
    auth: string | null;
    body: z.infer<typeof Sent>;
  }[] = [];

  answerFetch((input: string, init: RequestInit) => {
    const url = new URL(input);
    calls.push({
      auth: new Headers(init.headers).get("authorization"),
      body: Sent.parse(parseJson(z.string().parse(init.body))),
      query: Object.fromEntries(url.searchParams),
      route: `${init.method ?? "GET"} ${url.pathname}`,
    });
    const answer = answers[calls.length - 1] ?? answers.at(-1);

    return Promise.resolve(answer?.() ?? Response.json({}, { status: 500 }));
  });

  return calls;
};

const created = () =>
  Response.json({ created: { key: "OPENAI_API_KEY" }, failed: [] }, { status: 201 });

const lostAnswer = (changedMsAgo: number) => {
  const reads: Record<string, string>[] = [];
  answerFetch((input: string, init: RequestInit) => {
    const url = new URL(input);

    if (init.method === "POST") {
      return Promise.reject(
        new DOMException("The operation was aborted due to timeout", "TimeoutError"),
      );
    }

    reads.push({ route: url.pathname, ...Object.fromEntries(url.searchParams) });

    return Promise.resolve(
      Response.json(
        {
          envs: [
            { key: "OTHER", target: ["production"], type: "encrypted", value: "" },
            {
              key: "OPENAI_API_KEY",
              target: ["production", "preview"],
              type: "sensitive",
              updatedAt: Date.now() - changedMsAgo,
              value: "",
            },
          ],
        },
        { headers: { Date: new Date().toUTCString() } },
      ),
    );
  });

  return reads;
};

describe("setting a product's variable on Vercel", () => {
  it("upserts a name the team set, sensitive, for production and preview, in the bound project's team, as the founder", async () => {
    const calls = fakeVercel(created);

    assert.deepEqual(await setVercelEnv(REQUEST), { ok: true });
    assert.deepEqual(calls, [
      {
        auth: `Bearer ${TOKEN}`,
        body: {
          key: "OPENAI_API_KEY",
          target: ["production", "preview"],
          type: "sensitive",
          value: "sk-proj-acme",
        },
        query: { teamId: "team_1", upsert: "true" },
        route: "POST /v10/projects/prj_1/env",
      },
    ]);
  });

  it("names no team for a project in the founder's own account", async () => {
    const calls = fakeVercel(created);

    await setVercelEnv({ ...REQUEST, binding: { ...REQUEST.binding, teamId: null } });
    assert.deepEqual(calls[0]?.query, { upsert: "true" });
  });

  it("only creates a name the team never set, so a variable already on the project stays the founder's", async () => {
    const calls = fakeVercel(() =>
      Response.json(
        {
          error: {
            code: "ENV_ALREADY_EXISTS",
            message: "A variable with this name already exists",
          },
        },
        { status: 403 },
      ),
    );

    assert.deepEqual(await setVercelEnv({ ...REQUEST, replaces: false }), {
      error: "Vercel turned it down (403): A variable with this name already exists",
      ok: false,
    });
    assert.deepEqual(
      calls.map((c) => c.query),
      [{ teamId: "team_1" }],
    );
  });

  it("reads a 201 that failed as a failure, and never retries it as a readable variable", async () => {
    const calls = fakeVercel(() =>
      Response.json(
        { created: [], failed: [{ error: { code: "bad_type", key: "OPENAI_API_KEY" } }] },
        { status: 201 },
      ),
    );

    assert.deepEqual(await setVercelEnv(REQUEST), {
      error: "Vercel turned it down: bad_type",
      ok: false,
    });
    assert.deepEqual(
      calls.map((c) => c.body.type),
      ["sensitive"],
    );
  });

  it("answers with Vercel's reason, less any value or token it quotes", async () => {
    fakeVercel(() =>
      Response.json(
        {
          error: {
            code: "bad_request",
            message: `Value ${REQUEST.value} is invalid for a request signed ${TOKEN}`,
          },
        },
        { status: 400 },
      ),
    );

    const result = await setVercelEnv(REQUEST);
    assert.deepEqual(result, {
      error:
        "Vercel turned it down (400): Value [the value] is invalid for a request signed [the token]",
      ok: false,
    });
  });

  it("tries nothing more once the token or the plan is turned away", async () => {
    const calls = fakeVercel(() =>
      Response.json({ error: { code: "forbidden", message: "Not authorized" } }, { status: 403 }),
    );

    assert.deepEqual(await setVercelEnv(REQUEST), {
      error: "Vercel turned it down (403): Not authorized",
      ok: false,
    });
    assert.equal(calls.length, 1);
  });

  it("answers an unreachable Vercel as a failure rather than throwing", async () => {
    failFetch();

    assert.deepEqual(await setVercelEnv(REQUEST), { error: "fetch failed", ok: false });
  });

  describe("when Vercel's answer is lost", () => {
    it("counts the variable set once Vercel lists it as changed since the call", async () => {
      const reads = lostAnswer(0);

      assert.deepEqual(await setVercelEnv({ ...REQUEST, replaces: false }), { ok: true });
      assert.deepEqual(reads, [{ route: "/v10/projects/prj_1/env", teamId: "team_1" }]);
    });

    it("leaves a variable Vercel last changed before the call the founder's", async () => {
      lostAnswer(3_600_000);

      assert.deepEqual(await setVercelEnv({ ...REQUEST, replaces: false }), {
        error: "fetch failed",
        ok: false,
      });
    });
  });
});

describe("the values a deploy may not ship", () => {
  const acme = { id: "acme" };
  const beta = { id: "beta" };

  it("keeps one value a name per project of each product, replaced when the name is set again, and lets a deploy ship a public one", async () => {
    await keepEnvValue(acme, "prj_1", "OPENAI_API_KEY", "sk-proj-old");
    await keepEnvValue(acme, "prj_1", "OPENAI_API_KEY", "sk-proj-new");
    await keepEnvValue(beta, "prj_2", "RESEND_API_KEY", "re_beta_key");
    await keepEnvValue(acme, "prj_1", "NEXT_PUBLIC_STRIPE_KEY", "pk_live_acmePublishable");

    assert.equal(teamSetEnv(acme, "prj_1", "NEXT_PUBLIC_STRIPE_KEY"), true);
    assert.deepEqual(unshippableEnvValues(), [
      { kind: "env", name: "OPENAI_API_KEY", product: "acme", value: "sk-proj-new" },
      { kind: "env", name: "RESEND_API_KEY", product: "beta", value: "re_beta_key" },
    ]);
  });

  it("owns a name only on the project of the product that set it", async () => {
    await keepEnvValue(acme, "prj_1", "STRIPE_WEBHOOK_SECRET", "whsec_acme");

    assert.equal(teamSetEnv(acme, "prj_1", "STRIPE_WEBHOOK_SECRET"), true);
    assert.equal(teamSetEnv(acme, "prj_live", "STRIPE_WEBHOOK_SECRET"), false);
    assert.equal(teamSetEnv(beta, "prj_1", "STRIPE_WEBHOOK_SECRET"), false);
    assert.equal(teamSetEnv(acme, "prj_1", "DATABASE_URL"), false);
  });
});
