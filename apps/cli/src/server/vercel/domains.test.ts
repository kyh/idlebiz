import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { DomainNameSchema, attachDomain, domainOffer } from "./domains.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";

interceptNetwork();

const SCOPE = { teamId: "team_1", token: "vc_token" };
const BINDING = { projectId: "prj_1", projectName: "acme-site", teamId: "team_1" };

const registrar = (available: boolean) => {
  const asked: string[] = [];
  answerFetch((url) => {
    asked.push(url);

    return url.includes("/availability")
      ? Response.json({ available })
      : Response.json({ purchasePrice: "12.5", renewalPrice: 20, transferPrice: 20, years: 1 });
  });

  return asked;
};

describe("domainOffer", () => {
  it("prices a free domain in the team's scope, reading a price Vercel sends as text", async () => {
    const asked = registrar(true);

    assert.deepEqual(await domainOffer(SCOPE, "acme.dev"), {
      domain: "acme.dev",
      kind: "free",
      priceUsd: 12.5,
      renewalUsd: 20,
      years: 1,
    });
    assert.deepEqual(asked, [
      "https://api.vercel.com/v1/registrar/domains/acme.dev/availability?teamId=team_1",
      "https://api.vercel.com/v1/registrar/domains/acme.dev/price?teamId=team_1",
    ]);
  });

  it("asks no price for a domain that is taken", async () => {
    const asked = registrar(false);

    assert.deepEqual(await domainOffer(SCOPE, "acme.com"), { domain: "acme.com", kind: "taken" });
    assert.equal(asked.length, 1);
  });

  it("tells a refused token apart from a TLD Vercel does not sell", async () => {
    answerFetch(() => Response.json({ message: "nope" }, { status: 401 }));
    assert.deepEqual(await domainOffer(SCOPE, "acme.dev"), { kind: "refused" });

    answerFetch(() =>
      Response.json(
        { code: "tld_not_supported", message: "The TLD is not supported" },
        { status: 400 },
      ),
    );
    assert.deepEqual(await domainOffer(SCOPE, "acme.zz"), {
      domain: "acme.zz",
      kind: "unreadable",
      reason: "The TLD is not supported",
    });
  });
});

describe("attachDomain", () => {
  it("adds the domain to the bound project and passes on the records Vercel waits on", async () => {
    const bodies: string[] = [];
    answerFetch((url, init) => {
      assert.equal(url, "https://api.vercel.com/v10/projects/prj_1/domains?teamId=team_1");
      bodies.push(z.string().parse(init.body));

      return Response.json({
        apexName: "acme.dev",
        name: "acme.dev",
        projectId: "prj_1",
        verification: [{ domain: "_vercel.acme.dev", reason: "x", type: "TXT", value: "v=1" }],
        verified: false,
      });
    });

    assert.deepEqual(await attachDomain(BINDING, "vc_token", "acme.dev"), {
      kind: "unverified",
      records: [{ domain: "_vercel.acme.dev", type: "TXT", value: "v=1" }],
    });
    assert.deepEqual(bodies, ['{"name":"acme.dev"}']);
  });

  it("says why Vercel would not add it", async () => {
    answerFetch(() =>
      Response.json(
        {
          error: {
            code: "domain_taken",
            message: "The domain is already assigned to another Vercel project",
          },
        },
        { status: 409 },
      ),
    );

    assert.deepEqual(await attachDomain(BINDING, "vc_token", "acme.dev"), {
      kind: "failed",
      reason: "The domain is already assigned to another Vercel project",
    });
  });
});

describe("DomainNameSchema", () => {
  it("takes a domain lowercased and refuses a URL or a bare word", () => {
    assert.equal(DomainNameSchema.parse(" Acme.Dev "), "acme.dev");
    assert.equal(DomainNameSchema.safeParse("https://acme.dev").success, false);
    assert.equal(DomainNameSchema.safeParse("acme").success, false);
  });
});
