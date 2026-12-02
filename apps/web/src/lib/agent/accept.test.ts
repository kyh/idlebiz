import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { negotiateMediaType, notAcceptableBody, withVaryAccept } from "./accept.ts";

describe("negotiateMediaType", () => {
  it("defaults to HTML when the client states no constraint", () => {
    for (const header of [null, "", "   ", "*/*", "garbage-without-a-slash"]) {
      assert.equal(negotiateMediaType(header), "text/html");
    }
  });

  it("serves Markdown when the client asks for it", () => {
    for (const header of [
      "text/markdown",
      "text/markdown, text/html",
      "TEXT/MARKDOWN",
      "text/markdown;charset=utf-8",
    ]) {
      assert.equal(negotiateMediaType(header), "text/markdown");
    }
  });

  it("serves HTML to a browser's Accept header", () => {
    const browser =
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";

    assert.equal(negotiateMediaType(browser), "text/html");
  });

  it("ranks by q-value, then by the client's order", () => {
    assert.equal(negotiateMediaType("text/html;q=0.5, text/markdown;q=0.9"), "text/markdown");
    assert.equal(negotiateMediaType("text/markdown;q=0.2, text/html;q=0.8"), "text/html");
    assert.equal(negotiateMediaType("text/html, text/markdown"), "text/html");
  });

  it("never lets a wildcard resurrect a type rejected with q=0", () => {
    assert.equal(negotiateMediaType("text/html;q=0, */*"), "text/markdown");
    assert.equal(negotiateMediaType("text/markdown;q=0, */*;q=1"), "text/html");
    assert.equal(negotiateMediaType("text/html;q=0, text/*"), "text/markdown");
  });

  it("returns null only when nothing produced is acceptable", () => {
    assert.equal(negotiateMediaType("application/pdf"), null);
    assert.equal(negotiateMediaType("text/html;q=0, text/markdown;q=0"), null);
    assert.equal(negotiateMediaType("*/*;q=0"), null);
  });
});

describe("withVaryAccept", () => {
  it("adds Accept to an empty Vary", () => {
    assert.equal(withVaryAccept(null), "Accept");
    assert.equal(withVaryAccept(""), "Accept");
  });

  it("keeps Next's RSC tokens", () => {
    assert.equal(
      withVaryAccept("rsc, next-router-state-tree"),
      "rsc, next-router-state-tree, Accept",
    );
  });

  it("does not duplicate Accept, whatever its casing", () => {
    assert.equal(withVaryAccept("accept, rsc"), "accept, rsc");
  });
});

describe("notAcceptableBody", () => {
  it("lists what is available and echoes the request", () => {
    const body = notAcceptableBody("application/pdf");
    assert.ok(body.includes("- text/html"));
    assert.ok(body.includes("- text/markdown"));
    assert.ok(body.includes("You requested: application/pdf"));
    assert.ok(notAcceptableBody(null).includes("(no Accept header)"));
  });
});
