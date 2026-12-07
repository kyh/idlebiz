import assert from "node:assert/strict";
import { it } from "node:test";
import { RefusalError } from "./refusal.ts";
import * as store from "./store/store.ts";
import { getSecret, setSecret } from "./vault/vault.ts";
import {
  connectVercel,
  disconnectVercel,
  listVercelProjects,
  saveCompanyVercelToken,
  saveVercelToken,
  vercelTokenStatus,
} from "./vercel-connect.ts";
import { foundAcme, freshSave } from "./test-support/save.ts";
import { answerFetch, interceptNetwork } from "./test-support/network.ts";

interceptNetwork();

freshSave();

const foundProduct = () => {
  foundAcme();
  const [product] = store.listProducts();

  if (!product) {
    throw new Error("missing founding product");
  }

  return product;
};

type Override = (call: { pathname: string; teamId: string | null }) => Promise<Response> | null;

const vercelAccount = (override: Override = () => null) => {
  const tokens: (string | null)[] = [];
  answerFetch((url: string, init?: RequestInit) => {
    tokens.push(new Headers(init?.headers).get("authorization"));
    const { pathname, searchParams } = new URL(url);
    const overridden = override({ pathname, teamId: searchParams.get("teamId") });

    if (overridden) {
      return overridden;
    }

    if (pathname === "/v2/user") {
      return Promise.resolve(Response.json({ user: { username: "kai" } }));
    }

    if (pathname === "/v2/teams") {
      return Promise.resolve(Response.json({ teams: [] }));
    }

    return Promise.resolve(Response.json({ projects: [{ id: "prj_acme", name: "acme" }] }));
  });

  return tokens;
};

it("rejects an unknown product before replacing the founder's credential", async () => {
  await setSecret("VERCEL_TOKEN", "existing-token");

  await assert.rejects(
    connectVercel({
      productId: "missing",
      projectId: "prj_new",
      projectName: "new-project",
      token: "replacement-token",
    }),
    /no product missing/u,
  );

  assert.equal(getSecret("VERCEL_TOKEN"), "existing-token");
});

it("unbinds the active product without removing the token every product deploys with", async () => {
  const product = foundProduct();
  await connectVercel({
    productId: product.id,
    projectId: "prj_acme",
    projectName: "acme",
    token: "shared-token",
  });

  disconnectVercel(product.id);
  store.initStore();

  assert.equal(store.requireProduct(product.id).vercel, null);
  assert.equal(getSecret("VERCEL_TOKEN"), "shared-token");
});

it("binds a product with the saved token when none is given, leaving it as it was", async () => {
  await setSecret("VERCEL_TOKEN", "saved-token");
  const product = foundProduct();

  await connectVercel({ productId: product.id, projectId: "prj_acme", projectName: "acme" });

  assert.equal(store.requireProduct(product.id).vercel?.projectId, "prj_acme");
  assert.equal(getSecret("VERCEL_TOKEN"), "saved-token");
});

it("saves a token with no project picked, leaving the product for its first deploy to bind", async () => {
  const product = foundProduct();

  const connection = await saveVercelToken({ productId: product.id, token: "fresh-token" });

  assert.equal(getSecret("VERCEL_TOKEN"), "fresh-token");
  assert.equal(store.requireProduct(product.id).vercel, null);
  assert.deepEqual(connection, { kind: "token" });
});

it("answers every product with the first token, however it is saved, and only the one bound after", async () => {
  const product = foundProduct();

  assert.deepEqual(
    [
      await connectVercel({
        productId: product.id,
        projectId: "prj_a",
        projectName: "a",
        token: "first",
      }),
      await saveVercelToken({ productId: product.id, token: "second" }),
      await connectVercel({ productId: product.id, projectId: "prj_b", projectName: "b" }),
    ],
    [
      { kind: "token" },
      { kind: "product", productId: product.id },
      { kind: "product", productId: product.id },
    ],
  );
});

it("lists the saved token's projects when none is given", async () => {
  await setSecret("VERCEL_TOKEN", "saved-token");
  const tokens = vercelAccount();

  const listed = await listVercelProjects();

  assert.deepEqual(listed, {
    account: "kai",
    kind: "loaded",
    projects: [{ id: "prj_acme", name: "acme" }],
  });
  assert.deepEqual(new Set(tokens), new Set(["Bearer saved-token"]));
  assert.equal(getSecret("VERCEL_TOKEN"), "saved-token");
});

it("lists nothing, and asks Vercel nothing, with no token given or saved", async () => {
  const tokens = vercelAccount();

  assert.deepEqual(await listVercelProjects(), { kind: "refused" });
  assert.deepEqual(tokens, []);
});

const status = (code: number) => Promise.resolve(new Response("{}", { status: code }));

it("rejects a token Vercel refuses", async () => {
  vercelAccount(({ pathname }) => (pathname === "/v2/user" ? status(403) : null));
  assert.deepEqual(await listVercelProjects("revoked"), { kind: "refused" });

  vercelAccount(({ pathname }) => (pathname === "/v2/user" ? status(401) : null));
  assert.deepEqual(await listVercelProjects("mistyped"), { kind: "refused" });
});

it("tells Vercel out of reach apart from a refused token", async () => {
  vercelAccount(() => Promise.reject(new TypeError("fetch failed")));
  assert.deepEqual(await listVercelProjects("offline"), {
    kind: "unreachable",
    reason: "fetch failed",
  });

  vercelAccount(() => Promise.reject(new DOMException("timed out", "TimeoutError")));
  assert.partialDeepStrictEqual(await listVercelProjects("slow"), { kind: "unreachable" });
});

const twoTeams: Override = ({ pathname, teamId }) => {
  if (pathname === "/v2/teams") {
    return Promise.resolve(Response.json({ teams: [{ id: "team_a" }, { id: "team_b" }] }));
  }

  if (teamId !== null) {
    return Promise.resolve(Response.json({ projects: [{ id: `prj_${teamId}`, name: teamId }] }));
  }

  return null;
};

it("fails the listing when one team is down, rather than listing it short", async () => {
  vercelAccount((call) => (call.teamId === "team_a" ? status(500) : twoTeams(call)));

  assert.partialDeepStrictEqual(await listVercelProjects("token"), { kind: "unreachable" });
});

it("keeps every other project when the token is refused one team", async () => {
  vercelAccount((call) => (call.teamId === "team_a" ? status(403) : twoTeams(call)));

  assert.deepEqual(await listVercelProjects("token"), {
    account: "kai",
    kind: "loaded",
    projects: [
      { id: "prj_acme", name: "acme" },
      { id: "prj_team_b", name: "team_b", teamId: "team_b", teamName: undefined },
    ],
  });
});

it("lists a team-scoped token's projects when it is refused the personal account", async () => {
  vercelAccount((call) =>
    call.pathname === "/v9/projects" && call.teamId === null ? status(403) : twoTeams(call),
  );

  assert.deepEqual(await listVercelProjects("token"), {
    account: "kai",
    kind: "loaded",
    projects: [
      { id: "prj_team_a", name: "team_a", teamId: "team_a", teamName: undefined },
      { id: "prj_team_b", name: "team_b", teamId: "team_b", teamName: undefined },
    ],
  });
});

it("lists a token's own projects when it is refused the team list", async () => {
  vercelAccount(({ pathname }) => (pathname === "/v2/teams" ? status(403) : null));

  assert.deepEqual(await listVercelProjects("token"), {
    account: "kai",
    kind: "loaded",
    projects: [{ id: "prj_acme", name: "acme" }],
  });
});

it("names the team of a project that shares its name with a personal one", async () => {
  vercelAccount(({ pathname, teamId }) => {
    if (pathname === "/v2/teams") {
      return Promise.resolve(
        Response.json({
          teams: [
            { id: "team_a", name: "Acme Inc", slug: "acme-inc" },
            { id: "team_b", name: null, slug: "side-gig" },
          ],
        }),
      );
    }

    return teamId === null
      ? null
      : Promise.resolve(Response.json({ projects: [{ id: `prj_${teamId}`, name: "acme" }] }));
  });

  assert.deepEqual(await listVercelProjects("token"), {
    account: "kai",
    kind: "loaded",
    projects: [
      { id: "prj_acme", name: "acme" },
      { id: "prj_team_a", name: "acme", teamId: "team_a", teamName: "Acme Inc" },
      { id: "prj_team_b", name: "acme", teamId: "team_b", teamName: "side-gig" },
    ],
  });
});

it("lists a project the personal account and its team both return once, under the team", async () => {
  vercelAccount(({ pathname, teamId }) => {
    if (pathname === "/v2/teams") {
      return Promise.resolve(Response.json({ teams: [{ id: "team_a", name: "Acme Inc" }] }));
    }

    return teamId === null
      ? null
      : Promise.resolve(
          Response.json({
            projects: [
              { id: "prj_acme", name: "acme" },
              { id: "prj_docs", name: "docs" },
            ],
          }),
        );
  });

  assert.deepEqual(await listVercelProjects("token"), {
    account: "kai",
    kind: "loaded",
    projects: [
      { id: "prj_acme", name: "acme", teamId: "team_a", teamName: "Acme Inc" },
      { id: "prj_docs", name: "docs", teamId: "team_a", teamName: "Acme Inc" },
    ],
  });
});

it("keeps a company token Vercel takes, before any product has a project, showing its last four", async () => {
  answerFetch(() => Response.json({ user: { username: "kai" } }));

  assert.deepEqual(await saveCompanyVercelToken("vc_company_token_abcd"), { kind: "token" });
  assert.deepEqual(vercelTokenStatus(), { last4: "abcd", state: "set" });
});

it("keeps no company token Vercel turns away", async () => {
  answerFetch(() => Response.json({ error: { code: "forbidden" } }, { status: 403 }));

  await assert.rejects(saveCompanyVercelToken("vc_bad"), RefusalError);
  assert.deepEqual(vercelTokenStatus(), { state: "unset" });
});
