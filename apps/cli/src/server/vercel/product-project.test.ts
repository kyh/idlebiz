import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as store from "../store/store.ts";
import { foundAcme, freshSave } from "../test-support/save.ts";
import { fakeStripeCli } from "../test-support/stripe-cli.ts";
import {
  anyVercelToken,
  makeVercelProject,
  renewVercelToken,
  vercelTokenOf,
} from "./product-project.ts";

freshSave();

const cli = fakeStripeCli();

const ACME = { id: "acme" };

describe("a product's own Vercel project", () => {
  it("is made for it, its token kept and the product bound to it", async () => {
    foundAcme();
    assert.equal(anyVercelToken(), null);

    const made = await makeVercelProject(ACME);

    const binding = { projectId: "prj_site-acme", projectName: "acme", teamId: "team_1" };
    assert.deepEqual(made, { binding, kind: "made", token: "site-acme-token-0" });
    assert.deepEqual(store.getProduct("acme")?.vercel, binding);
    assert.equal(vercelTokenOf("acme"), "site-acme-token-0");
    assert.equal(anyVercelToken(), "site-acme-token-0");
  });

  it("takes a few letters of its own when the founder has a project of that name", async () => {
    foundAcme();
    cli.refuse("add vercel/project", {
      code: "PROVIDER_ERROR",
      message: "A project named acme already exists",
    });

    const made = await makeVercelProject(ACME);

    assert.ok(made.kind === "made");
    assert.match(made.binding.projectName, /^acme-[0-9a-f]{4}$/u);
  });

  it("gets the token Stripe holds now, and a new one only when that is the one turned away", async () => {
    foundAcme();
    await makeVercelProject(ACME);

    assert.deepEqual(await renewVercelToken(ACME, "an-older-token"), {
      kind: "renewed",
      token: "site-acme-token-0",
    });
    assert.ok(!cli.calls().some((call) => call.startsWith("rotate")));

    await renewVercelToken(ACME, "site-acme-token-0");
    assert.equal(vercelTokenOf("acme"), "site-acme-token-1");
  });
});
