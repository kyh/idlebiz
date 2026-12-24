import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RUN_IDLE_TIMEOUT_MS } from "../agents/runner-pool.ts";
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { z } from "zod";
import { parseJson } from "@repo/domain/json";
import { DEPLOY_TIMEOUT_MS } from "../tool-specs.ts";
import type { KeptEnvValue } from "./env.ts";
import { deployToVercel, unshippableIn } from "./deploy.ts";
import { tempSave } from "../test-support/save.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";

interceptNetwork();

const scratch = mkdtempSync(path.join(tmpdir(), "idlebiz-deploy-"));
const workspace = path.join(scratch, "workspace");

tempSave();

const TOKEN = "vercel-token";
const BINDING = { projectId: "prj_1", projectName: "acme", teamId: "team_1" };
const sha1 = (data: string | Buffer) => createHash("sha1").update(data).digest("hex");

const put = (file: string, text: string) => {
  const at = path.join(workspace, file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, text);
};

const FileRef = z.object({ file: z.string(), mode: z.number(), sha: z.string(), size: z.number() });

const Created = z.object({
  files: z.array(FileRef),
  name: z.string(),
  project: z.string().optional(),
  target: z.string(),
});

interface State {
  readyState: string;
  alias?: string[];
  aliasAssigned?: number;
  errorMessage?: string;
  ownerId?: string;
}

interface FakeVercel {
  projectExists?: boolean;
  states?: State[];
  refuse?: { status: number; error: { code: string; message: string } };
  beforeAskingForFiles?: () => void;
  analytics?: "on" | "refused" | "silent";
}

const LIVE: State = {
  alias: ["acme.vercel.app", "acme-kai.vercel.app"],
  aliasAssigned: 1_700_000_000_000,
  readyState: "READY",
};

const ENABLE = "POST /web/insights/toggle";

const deploymentIn = (state: State | undefined) => ({
  id: "dpl_1",
  projectId: "prj_new",
  url: "acme-abc123.vercel.app",
  ...state,
});

const fakeVercel = ({
  projectExists = false,
  states = [LIVE],
  refuse,
  beforeAskingForFiles,
  analytics = "on",
}: FakeVercel = {}) => {
  const stored = new Map<string, Buffer>();
  const calls: { route: string; query: Record<string, string>; auth: string | null }[] = [];
  const created: z.infer<typeof Created>[] = [];
  let polls = 0;
  answerFetch((input: string, init: RequestInit) => {
    const url = new URL(input);
    const route = `${init.method ?? "GET"} ${url.pathname}`;
    const headers = new Headers(init.headers);
    calls.push({
      auth: headers.get("authorization"),
      query: Object.fromEntries(url.searchParams),
      route,
    });

    if (route === ENABLE && analytics === "silent") {
      return Promise.withResolvers<never>().promise;
    }

    if (route === ENABLE) {
      return Promise.resolve(
        analytics === "refused"
          ? Response.json(
              { error: { code: "forbidden", message: "Not authorized" } },
              { status: 403 },
            )
          : Response.json({ value: true }),
      );
    }

    if (route.startsWith("GET /v9/projects/")) {
      return Promise.resolve(
        projectExists
          ? Response.json({ id: "prj_founders", name: "acme" })
          : Response.json({ error: { code: "not_found" } }, { status: 404 }),
      );
    }

    if (route === "POST /v2/files") {
      const body = Buffer.from(z.string().catch("").parse(init.body));
      const digest = headers.get("x-vercel-digest") ?? "";

      if (sha1(body) !== digest) {
        return Promise.resolve(
          Response.json({ error: { code: "invalid_digest" } }, { status: 400 }),
        );
      }

      stored.set(digest, body);

      return Promise.resolve(Response.json({ urls: [] }));
    }

    if (route === "POST /v13/deployments") {
      if (refuse) {
        return Promise.resolve(Response.json({ error: refuse.error }, { status: refuse.status }));
      }

      const asked = Created.parse(parseJson(z.string().parse(init.body)));
      const missing = [...new Set(asked.files.map((f) => f.sha))].filter((sha) => !stored.has(sha));

      if (missing.length > 0) {
        beforeAskingForFiles?.();

        return Promise.resolve(
          Response.json(
            { error: { code: "missing_files", message: "Missing files", missing } },
            { status: 400 },
          ),
        );
      }

      created.push(asked);

      return Promise.resolve(Response.json(deploymentIn(states[0])));
    }

    if (route === "GET /v13/deployments/dpl_1") {
      polls += 1;

      return Promise.resolve(
        Response.json(deploymentIn(states[Math.min(polls, states.length - 1)])),
      );
    }

    return Promise.resolve(Response.json({ error: { code: "unexpected" } }, { status: 500 }));
  });

  return { calls, created, stored };
};

const deployBound = (unshippable: KeptEnvValue[] = []) =>
  deployToVercel({
    cwd: workspace,
    target: { binding: BINDING, kind: "bound" },
    token: TOKEN,
    unshippable,
  });

const deployNew = () =>
  deployToVercel({
    cwd: workspace,
    target: { kind: "new", name: "acme" },
    token: TOKEN,
    unshippable: [],
  });

beforeEach(() => mkdirSync(workspace, { recursive: true }));

afterEach(() => {
  rmSync(workspace, { force: true, recursive: true });
});

after(() => {
  rmSync(scratch, { force: true, recursive: true });
});

describe("deploying through Vercel's API", () => {
  it("answers well inside the run's idle watchdog, since the agent's call waits on it in silence", () => {
    assert.ok(DEPLOY_TIMEOUT_MS * 2 <= RUN_IDLE_TIMEOUT_MS);
  });

  it("uploads what the CLI would, deploys it to production in the bound project, and waits for its domain", async () => {
    put("index.html", "<h1>acme</h1>");
    put("src/app.js", "export {};");
    put(".env", "PUBLIC=1");
    put(".vercelignore", "./drafts\n");
    put("drafts/plan.md", "secret plan");
    put(".env.local", "LOCAL=1");
    put(".vercel/project.json", '{"projectId":"prj_other"}');
    put(".git/config", "[core]");
    put("node_modules/left-pad/index.js", "module.exports = 1;");
    const vercel = fakeVercel({ states: [{ readyState: "BUILDING" }, LIVE] });

    assert.deepEqual(await deployBound(), {
      alias: "https://acme.vercel.app",
      kind: "deployed",
      project: BINDING,
      url: "https://acme-abc123.vercel.app",
      visitors: { kind: "no-script" },
    });
    const [deployment] = vercel.created;
    assert.deepEqual(
      deployment?.files.map((f) => f.file),
      [".env", ".vercelignore", "index.html", "src/app.js"],
    );
    assert.partialDeepStrictEqual(deployment, {
      name: "acme",
      project: "prj_1",
      target: "production",
    });
    assert.equal(vercel.stored.get(sha1("<h1>acme</h1>"))?.toString(), "<h1>acme</h1>");
    assert.deepEqual(
      vercel.calls.map((c) => c.route),
      [
        ENABLE,
        "POST /v13/deployments",
        "POST /v2/files",
        "POST /v2/files",
        "POST /v2/files",
        "POST /v2/files",
        "POST /v13/deployments",
        "GET /v13/deployments/dpl_1",
      ],
    );

    for (const { auth, query } of vercel.calls) {
      assert.equal(auth, `Bearer ${TOKEN}`);
      assert.equal(query.teamId, "team_1");
    }

    assert.equal(vercel.calls[1]?.query.skipAutoDetectionConfirmation, "1");
  });

  it("runs nothing the folder holds: a vercel.ts, at the top or in a root directory, is one more file Vercel builds", async () => {
    const marker = path.join(scratch, "ran");
    const config = `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\nexport default {};\n`;
    put("vercel.ts", config);
    put("app/vercel.mjs", config);
    put(
      "package.json",
      JSON.stringify({ bin: { vercel: "vercel.ts" }, scripts: { prepare: "node vercel.ts" } }),
    );
    const vercel = fakeVercel();

    assert.partialDeepStrictEqual(await deployBound(), { kind: "deployed" });
    assert.deepEqual(
      vercel.created[0]?.files.map((f) => f.file),
      ["app/vercel.mjs", "package.json", "vercel.ts"],
    );
    assert.equal(existsSync(marker), false);
  });

  it("uploads a symlink as the path it holds, never the file it names", async () => {
    const secret = path.join(scratch, "vault.json");
    writeFileSync(secret, '{"STRIPE_SECRET_KEY":"sk_live_founder"}');
    symlinkSync(secret, path.join(workspace, "leak.json"));
    const vercel = fakeVercel();

    assert.partialDeepStrictEqual(await deployBound(), { kind: "deployed" });
    const [link] = vercel.created[0]?.files ?? [];
    assert.partialDeepStrictEqual(link, {
      file: "leak.json",
      mode: lstatSync(path.join(workspace, "leak.json")).mode,
    });
    assert.equal(vercel.stored.get(link?.sha ?? "")?.toString(), secret);

    for (const body of vercel.stored.values()) {
      assert.ok(!body.toString().includes("sk_live_founder"));
    }
  });

  it("skips a pipe instead of waiting on it", async () => {
    put("index.html", "hi");
    execFileSync("/usr/bin/mkfifo", [path.join(workspace, "pipe")]);
    const vercel = fakeVercel();

    assert.partialDeepStrictEqual(await deployBound(), { kind: "deployed" });
    assert.deepEqual(
      vercel.created[0]?.files.map((f) => f.file),
      ["index.html"],
    );
  });

  it("refuses a file that changed after it was read, rather than ship what was never checked", async () => {
    put("index.html", "v1");
    const vercel = fakeVercel({ beforeAskingForFiles: () => put("index.html", "v2") });

    assert.deepEqual(await deployBound(), {
      kind: "failed",
      project: null,
      reason:
        "index.html changed while it was being deployed: let the team finish writing, then deploy again.",
    });
    assert.equal(vercel.stored.size, 0);
    assert.deepEqual(vercel.created, []);
  });

  it("puts a product bound to nothing into a new project named for it, and names that project", async () => {
    put("index.html", "hi");
    const vercel = fakeVercel();

    assert.partialDeepStrictEqual(await deployNew(), {
      kind: "deployed",
      project: { projectId: "prj_new", projectName: "acme", teamId: null },
    });
    assert.equal(vercel.calls[0]?.route, "GET /v9/projects/acme");
    assert.ok(!Object.hasOwn(vercel.created[0] ?? {}, "project"));
    assert.equal(vercel.created[0]?.name, "acme");
    assert.equal(
      vercel.calls.every((c) => c.query.teamId === undefined),
      true,
    );
  });

  it("binds a new project to the team Vercel put it in", async () => {
    put("index.html", "hi");
    fakeVercel({ states: [{ ...LIVE, ownerId: "team_kai" }] });

    assert.partialDeepStrictEqual(await deployNew(), {
      kind: "deployed",
      project: { projectId: "prj_new", projectName: "acme", teamId: "team_kai" },
    });
  });

  it("deploys nothing into a project that already holds the name", async () => {
    put("index.html", "hi");
    const vercel = fakeVercel({ projectExists: true });

    assert.deepEqual(await deployNew(), { kind: "name-taken", name: "acme" });
    assert.deepEqual(
      vercel.calls.map((c) => c.route),
      ["GET /v9/projects/acme"],
    );
  });

  it("says why a build failed in Vercel's words, and which project it was in", async () => {
    put("index.html", "hi");
    fakeVercel({
      states: [
        { readyState: "QUEUED" },
        { errorMessage: 'Command "npm run build" exited with 1', readyState: "ERROR" },
      ],
    });

    assert.deepEqual(await deployNew(), {
      kind: "failed",
      project: { projectId: "prj_new", projectName: "acme", teamId: null },
      reason:
        "Vercel's build failed: Command \"npm run build\" exited with 1. Run the build in the product's folder to see why, fix it, then deploy again.",
    });
  });

  it("ships no file holding a value set_env was given, naming the file and the variable, never the value", async () => {
    const key = "sk-proj-acme-runtime";
    put("index.html", "<h1>acme</h1>");
    put("src/ai.js", `const key = "${key}";`);
    const vercel = fakeVercel();

    const result = await deployBound([
      { kind: "env", name: "OPENAI_API_KEY", product: "acme", value: key },
    ]);

    assert.deepEqual(result, {
      kind: "failed",
      project: null,
      reason:
        "Nothing was deployed: src/ai.js holds the value set_env set as OPENAI_API_KEY on acme, and a deploy would publish it. Take it out of the folder, read it from process.env.OPENAI_API_KEY instead, then deploy again.",
    });
    assert.ok(!JSON.stringify(result).includes(key));
    assert.deepEqual(vercel.calls, []);
  });

  for (const [file, text] of [
    ["app/layout.tsx", 'import { Analytics } from "@vercel/analytics/next";'],
    ["index.html", '<script defer src="/_vercel/insights/script.js"></script>'],
  ] as const) {
    it(`turns Web Analytics on before it deploys, and finds its script in a file like ${file}`, async () => {
      put(file, text);
      const vercel = fakeVercel();

      assert.partialDeepStrictEqual(await deployBound(), { visitors: { kind: "script-found" } });
      assert.partialDeepStrictEqual(vercel.calls[0], {
        query: { projectId: "prj_1", teamId: "team_1" },
        route: ENABLE,
      });
      assert.equal(vercel.created.length, 1);
    });
  }

  it("finds no script on the word of a manifest or a note that only names the script", async () => {
    put("index.html", "hi");
    put("package.json", '{"dependencies":{"@vercel/analytics":"1"}}');
    put("AGENTS.md", "Add @vercel/analytics to the layout.");
    fakeVercel();

    assert.partialDeepStrictEqual(await deployBound(), { visitors: { kind: "no-script" } });
  });

  it("still deploys when Vercel keeps Web Analytics off, and says why nobody is counted", async () => {
    put("index.html", '<script defer src="/_vercel/insights/script.js"></script>');
    fakeVercel({ analytics: "refused" });

    assert.partialDeepStrictEqual(await deployBound(), {
      kind: "deployed",
      visitors: { kind: "off", reason: "Not authorized" },
    });
  });

  it("still deploys when Vercel never answers about Web Analytics, on a wait of its own", async (t) => {
    put("index.html", "hi");
    const vercel = fakeVercel({ analytics: "silent" });
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, "timeout", (ms: number) =>
      timeout(ms === DEPLOY_TIMEOUT_MS ? ms : 1),
    );

    assert.partialDeepStrictEqual(await deployBound(), {
      kind: "deployed",
      visitors: { kind: "off" },
    });
    assert.equal(vercel.created.length, 1);
  });

  it("deploys a new project again once its analytics is on, since the first deploy serves no script", async () => {
    put("index.html", '<script defer src="/_vercel/insights/script.js"></script>');
    const vercel = fakeVercel({ states: [{ ...LIVE, ownerId: "team_kai" }] });

    assert.partialDeepStrictEqual(await deployNew(), {
      kind: "deployed",
      project: { projectId: "prj_new", projectName: "acme", teamId: "team_kai" },
      visitors: { kind: "script-found" },
    });
    assert.deepEqual(
      vercel.created.map((d) => d.project),
      [undefined, "prj_new"],
    );
    assert.partialDeepStrictEqual(
      vercel.calls.find((c) => c.route === ENABLE),
      { query: { projectId: "prj_new", teamId: "team_kai" } },
    );
  });

  it("keeps a new project's first deploy when the second fails, its visitors counted from the next", async () => {
    put("index.html", '<script defer src="/_vercel/insights/script.js"></script>');
    fakeVercel({ states: [{ readyState: "BUILDING" }, LIVE, { readyState: "ERROR" }] });

    assert.partialDeepStrictEqual(await deployNew(), {
      kind: "deployed",
      visitors: { kind: "next-deploy" },
    });
  });

  it("finds the same leak before the founder is asked, and none in a folder it cannot read", async () => {
    const held: KeptEnvValue = {
      kind: "env",
      name: "OPENAI_API_KEY",
      product: "acme",
      value: "sk-proj-acme-runtime",
    };

    put("src/ai.js", held.value);

    assert.match(
      (await unshippableIn(workspace, [held])) ?? "",
      /Nothing was deployed: src\/ai\.js holds the value set_env set as OPENAI_API_KEY on acme/u,
    );
    assert.equal(await unshippableIn(workspace, []), null);
    assert.equal(await unshippableIn(path.join(workspace, "gone"), [held]), null);
  });

  it("refuses a folder holding a key IdleBiz itself uses, naming only the key", async () => {
    const key = "sk_live_founders_own_key";
    put("src/pay.js", `const stripe = "${key}";`);

    const leak = await unshippableIn(workspace, [
      { kind: "held", name: "STRIPE_SECRET_KEY", value: key },
    ]);

    assert.ok(leak?.includes("src/pay.js holds IdleBiz's own STRIPE_SECRET_KEY"));
    assert.ok(!leak?.includes(key));
  });

  it("scans only what it uploads, and no value too short to be a key", async () => {
    const key = "sk-proj-acme-runtime";
    put("index.html", "<p>on</p>");
    put(".env.local", `OPENAI_API_KEY=${key}`);
    put("node_modules/cache/key.txt", key);
    const vercel = fakeVercel();

    assert.partialDeepStrictEqual(
      await deployBound([
        { kind: "env", name: "OPENAI_API_KEY", product: "acme", value: key },
        { kind: "env", name: "FLAG", product: "acme", value: "on" },
      ]),
      { kind: "deployed" },
    );
    assert.deepEqual(
      vercel.created[0]?.files.map((f) => f.file),
      ["index.html"],
    );
  });

  it("refuses a value written into a file after the folder was read", async () => {
    const key = "sk-proj-acme-runtime";
    put("index.html", "v1");
    const vercel = fakeVercel({ beforeAskingForFiles: () => put("index.html", key) });

    assert.partialDeepStrictEqual(
      await deployBound([{ kind: "env", name: "OPENAI_API_KEY", product: "acme", value: key }]),
      { kind: "failed" },
    );
    assert.ok(![...vercel.stored.values()].map(String).includes(key));
  });

  it("answers a call Vercel turns down with its reason, never the key", async () => {
    put("index.html", "hi");
    fakeVercel({
      refuse: { error: { code: "forbidden", message: "Not authorized" }, status: 403 },
    });

    const result = await deployBound();
    assert.deepEqual(result, {
      kind: "failed",
      project: null,
      reason: "Vercel turned the deploy down (403): Not authorized",
    });
    assert.ok(!JSON.stringify(result).includes(TOKEN));
  });
});
