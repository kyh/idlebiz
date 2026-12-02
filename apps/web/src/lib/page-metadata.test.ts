import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ogImagePath, pageMetadata } from "./page-metadata.ts";

describe("pageMetadata", () => {
  it("gives X the page's own card, since twitter:* outranks og:* there", () => {
    const metadata = pageMetadata("/privacy", "Privacy", "What the site collects.");
    assert.deepEqual(metadata.twitter, {
      card: "summary_large_image",
      creator: "@kaiyuhsu",
      description: "What the site collects.",
      images: [
        {
          alt: "Privacy | IdleBiz — What the site collects.",
          height: 630,
          url: "/privacy/opengraph-image",
          width: 1200,
        },
      ],
      title: "Privacy | IdleBiz",
    });
  });

  it("points each page at its own share card", () => {
    assert.equal(ogImagePath("/"), "/opengraph-image");
    assert.equal(ogImagePath("/terms"), "/terms/opengraph-image");
  });

  it("carries the office clip, absolute, on the home page alone", () => {
    assert.deepEqual(pageMetadata("/", null).openGraph?.videos, [
      {
        height: 630,
        secureUrl: "https://idlebiz.com/og/og.mp4",
        type: "video/mp4",
        url: "https://idlebiz.com/og/og.mp4",
        width: 1200,
      },
    ]);
    assert.ok(!Object.hasOwn(pageMetadata("/about", "About").openGraph ?? {}, "videos"));
  });
});
