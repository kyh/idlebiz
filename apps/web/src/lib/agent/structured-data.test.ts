import type { Graph } from "schema-dts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { aboutPage, privacyPage, termsPage } from "./site-content.ts";
import { homeGraph, organization, pageGraph, serializeJsonLd } from "./structured-data.ts";

describe("homeGraph", () => {
  it("identifies the organization, the site and the app", () => {
    const types = homeGraph["@graph"].map((node) => node["@type"]);
    assert.deepEqual(types, ["Organization", "WebSite", "SoftwareApplication", "VideoObject"]);
  });

  it("describes the office clip with absolute URLs and an ISO duration", () => {
    const app = homeGraph["@graph"].find((node) => node["@type"] === "SoftwareApplication");
    const video = homeGraph["@graph"].find((node) => node["@type"] === "VideoObject");
    assert.partialDeepStrictEqual(app, {
      operatingSystem: "macOS",
      video: { "@id": "https://idlebiz.com/#video" },
    });
    assert.partialDeepStrictEqual(video, {
      contentUrl: "https://idlebiz.com/og/og.mp4",
      duration: "PT8S",
      thumbnailUrl: "https://idlebiz.com/og/og.jpg",
    });
  });

  it("requires Apple silicon, since every released .dmg is arm64", () => {
    const app = homeGraph["@graph"].find((node) => node["@type"] === "SoftwareApplication");
    assert.ok(app !== undefined && "softwareRequirements" in app);
    assert.match(app.softwareRequirements, /^An Apple silicon Mac/u);
  });

  it("gives the organization a contact point and no invented address", () => {
    assert.equal(organization.contactPoint[0]?.email, "kai@kyh.io");
    assert.ok(!("address" in organization));
    assert.ok(!("telephone" in organization));
  });
});

describe("pageGraph", () => {
  it("types the page from its content", () => {
    const [, page] = pageGraph(aboutPage)["@graph"];
    assert.equal(page?.["@type"], "AboutPage");
    assert.equal(page?.url, "https://idlebiz.com/about");
  });

  it("types each legal document as a WebPage at its own URL", () => {
    for (const legal of [privacyPage, termsPage]) {
      const [, page] = pageGraph(legal)["@graph"];
      assert.equal(page?.["@type"], "WebPage");
      assert.equal(page?.name, legal.title);
      assert.equal(page?.url, `https://idlebiz.com${legal.path}`);
      assert.partialDeepStrictEqual(page, { dateModified: "2026-11-25" });
    }
  });

  it("places each page under the home page in a breadcrumb", () => {
    const breadcrumb = pageGraph(aboutPage)["@graph"].find(
      (node) => node["@type"] === "BreadcrumbList",
    );

    assert.equal(breadcrumb?.["@type"], "BreadcrumbList");
    assert.deepEqual(breadcrumb.itemListElement, [
      { "@type": "ListItem", item: "https://idlebiz.com", name: "IdleBiz", position: 1 },
      { "@type": "ListItem", item: "https://idlebiz.com/about", name: "About", position: 2 },
    ]);
  });
});

describe("serializeJsonLd", () => {
  it("cannot close its script tag early", () => {
    const graph = {
      "@context": "https://schema.org",
      "@graph": [{ "@type": "Thing", name: "</script><script>alert(1)</script>" }],
    } satisfies Graph;

    const json = serializeJsonLd(graph);

    assert.ok(!json.includes("<"));
    assert.deepEqual(JSON.parse(json), graph);
  });
});
