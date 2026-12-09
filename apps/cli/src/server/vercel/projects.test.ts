import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tempSave } from "../test-support/save.ts";
import { latestDeployment, productionHosts, visitQuery, webAnalyticsVisitors } from "./projects.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";

interceptNetwork();

tempSave();

const project = { projectId: "prj_1", projectName: "acme", teamId: "team_1" };
const ownProject = (projectId: string) => ({ projectId, projectName: "acme", teamId: null });

describe("visitQuery", () => {
  it("asks for every visit when given no window", () => {
    assert.deepEqual(visitQuery({ projectId: "prj_1" }, {}), { projectId: "prj_1" });
  });

  it("sends since and until together: the API refuses one without the other", () => {
    const query = visitQuery(project, { span: { since: 0, until: 86_400_000 } });
    assert.partialDeepStrictEqual(query, {
      since: "1970-01-01T00:00:00.000Z",
      until: "1970-01-02T00:00:00.000Z",
    });
  });

  it("counts a path and what is under it, not its lookalike neighbours", () => {
    assert.equal(
      visitQuery(project, { under: "/b/launch" }).filter,
      "requestPath eq '/b/launch' or startswith(requestPath, '/b/launch/')",
    );
    assert.equal(
      visitQuery(project, { under: "/guides/" }).filter,
      "requestPath eq '/guides/' or startswith(requestPath, '/guides/')",
    );
  });
});

const vercel = (answer: () => Promise<Response>) => {
  const seen = { calls: 0 };
  answerFetch(() => {
    seen.calls += 1;

    return answer();
  });

  return seen;
};

const status = (code: number) => () => Promise.resolve(new Response("{}", { status: code }));

describe("webAnalyticsVisitors", () => {
  it("counts the project's visitors in its team, as the founder", async () => {
    const asked: { url: URL; auth: string | null }[] = [];
    answerFetch((url: string, init?: RequestInit) => {
      asked.push({ auth: new Headers(init?.headers).get("authorization"), url: new URL(url) });

      return Promise.resolve(Response.json({ data: { visitors: 7 } }));
    });

    assert.equal(await webAnalyticsVisitors(project, "tok", { under: "/b/launch" }), 7);
    assert.deepEqual(
      asked.map(({ auth, url }) => [auth, Object.fromEntries(url.searchParams)]),
      [
        [
          "Bearer tok",
          {
            filter: "requestPath eq '/b/launch' or startswith(requestPath, '/b/launch/')",
            projectId: "prj_1",
            teamId: "team_1",
          },
        ],
      ],
    );
  });
});

describe("latestDeployment", () => {
  it("reads the latest production deploy", async () => {
    vercel(() =>
      Promise.resolve(
        Response.json({
          deployments: [{ createdAt: 5, readyState: "READY", url: "acme.vercel.app" }],
        }),
      ),
    );

    assert.deepEqual(await latestDeployment(ownProject("prj_live"), "saved-token"), {
      deployment: { createdAt: 5, state: "READY", url: "https://acme.vercel.app" },
      kind: "deployed",
    });
  });

  it("tells a refused token apart from nothing deployed", async () => {
    vercel(status(401));
    assert.deepEqual(await latestDeployment(ownProject("prj_revoked"), "saved-token"), {
      kind: "refused",
    });

    vercel(status(403));
    assert.deepEqual(
      await latestDeployment({ ...project, projectId: "prj_other_team" }, "saved-token"),
      {
        kind: "refused",
      },
    );
  });

  it("reads an outage or an empty project as nothing deployed", async () => {
    vercel(status(500));
    assert.deepEqual(await latestDeployment(ownProject("prj_down"), "saved-token"), {
      kind: "none",
    });

    vercel(() => Promise.reject(new TypeError("fetch failed")));
    assert.deepEqual(await latestDeployment(ownProject("prj_offline"), "saved-token"), {
      kind: "none",
    });

    vercel(() => Promise.resolve(Response.json({ deployments: [] })));
    assert.deepEqual(await latestDeployment(ownProject("prj_empty"), "saved-token"), {
      kind: "none",
    });
  });

  it("asks again once the founder reconnects, not after the refusal's cache runs out", async () => {
    const refused = vercel(status(401));
    await latestDeployment(ownProject("prj_reconnect"), "saved-token");
    await latestDeployment(ownProject("prj_reconnect"), "saved-token");
    assert.equal(refused.calls, 1);

    vercel(() =>
      Promise.resolve(
        Response.json({ deployments: [{ createdAt: 1, state: "READY", url: "acme.app" }] }),
      ),
    );

    assert.partialDeepStrictEqual(
      await latestDeployment(ownProject("prj_reconnect"), "fresh-token"),
      { kind: "deployed" },
    );
  });
});

describe("productionHosts", () => {
  const binding = { projectId: "prj_1", projectName: "acme", teamId: "team_1" };

  it("lists the verified domains production answers on, as a URL's host reads", async () => {
    const asked: string[] = [];
    answerFetch((url: string) => {
      asked.push(url);

      return Promise.resolve(
        Response.json({
          domains: [
            { name: "acme.vercel.app", verified: true },
            { name: "Shop.Acme.dev", verified: true },
            { name: "pending.acme.dev", verified: false },
          ],
          pagination: { count: 3, next: null, prev: null },
        }),
      );
    });

    assert.deepEqual(await productionHosts(binding, "tok"), {
      hosts: ["acme.vercel.app", "shop.acme.dev"],
      kind: "listed",
    });
    assert.deepEqual(asked, [
      "https://api.vercel.com/v9/projects/prj_1/domains?limit=100&production=true&teamId=team_1",
    ]);
  });

  it("tells a refused token apart from Vercel being out of reach", async () => {
    vercel(status(403));
    assert.deepEqual(await productionHosts(binding, "tok"), { kind: "refused" });

    vercel(() => Promise.reject(new TypeError("fetch failed")));
    assert.deepEqual(await productionHosts({ ...binding, teamId: null }, "tok"), {
      kind: "unreachable",
      reason: "fetch failed",
    });
  });
});
