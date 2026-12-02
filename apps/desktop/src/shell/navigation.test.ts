import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EXTERNAL_OPEN_SPACING_MS,
  classify,
  comparableOrigin,
  createExternalOpens,
  pageOrigin,
} from "./navigation.ts";

const pinned = "http://127.0.0.1:4664";

describe("the window's pin", () => {
  it("keeps the pinned origin on any path", () => {
    assert.equal(classify("http://127.0.0.1:4664/settings?tab=1", pinned), "allow");
    assert.equal(classify("http://127.0.0.1:52100/?handoff=n", "http://127.0.0.1:52100"), "allow");
  });

  it("compares origins, not prefixes", () => {
    assert.equal(classify("http://127.0.0.1:46640/", pinned), "open-externally");
    assert.equal(classify("http://localhost:4664/", pinned), "open-externally");
    assert.equal(classify("https://127.0.0.1:4664/", pinned), "open-externally");
  });

  it("takes a login in the url for no origin", () => {
    assert.equal(comparableOrigin(new URL("http://127.0.0.1:4664@evil.example/")), null);
    assert.equal(classify("http://127.0.0.1:4664@evil.example/", pinned), "open-externally");
    assert.equal(classify("http://user@127.0.0.1:4664/", pinned), "open-externally");
    assert.equal(classify("http://:secret@127.0.0.1:4664/", pinned), "open-externally");
    assert.equal(classify("file://localhost@evil/", pinned), "deny");
  });

  it("opens other web pages in the browser and refuses the rest", () => {
    assert.equal(classify("https://example.com/", pinned), "open-externally");
    assert.equal(classify("file:///etc/passwd", pinned), "deny");
    // oxlint-disable-next-line no-script-url -- the pin must refuse one
    assert.equal(classify("javascript:alert(1)", pinned), "deny");
    assert.equal(classify("devtools://devtools/", pinned), "deny");
    assert.equal(classify("not a url", pinned), "deny");
  });

  it("leaves the page for no blank document", () => {
    for (const blank of ["about:srcdoc", "about:blank", "about:config"]) {
      assert.equal(classify(blank, pinned), "deny");
    }
  });
});

describe("main's page", () => {
  it("is plain http on loopback at a port", () => {
    assert.equal(pageOrigin("http://127.0.0.1:52100/?handoff=n"), "http://127.0.0.1:52100");

    for (const refused of [
      "https://127.0.0.1:52100/",
      "http://localhost:52100/",
      "http://127.0.0.1/",
      "http://127.0.0.1:0/",
      "http://example.com:52100/",
      "http://me@127.0.0.1:52100/",
      "file:///",
      "not a url",
    ]) {
      assert.equal(pageOrigin(refused), null, refused);
    }
  });
});

describe("the browser", () => {
  it("opens at most once a second", () => {
    const opens = createExternalOpens();

    assert.equal(opens.allow(10_000), true);
    assert.equal(opens.allow(10_400), false);
    assert.equal(opens.allow(10_000 + EXTERNAL_OPEN_SPACING_MS), true);
  });
});
