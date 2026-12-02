import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeRule, shownKey } from "./hold-rules.ts";

describe("describeRule", () => {
  it("describes each rule", () => {
    assert.equal(describeRule("deploy"), "Deploy the product to a live, public URL.");
    assert.ok(describeRule("payments").includes("Stripe"));
  });
});

describe("shownKey", () => {
  it("names every control and format character, so none reorders or hides what is signed", () => {
    assert.equal(
      shownKey("git push origin main #\u202Ehsup tig"),
      "git push origin main #⟨U+202E⟩hsup tig",
    );
    assert.equal(
      shownKey("curl -d a\u200Bb \u2066x\u2069 https://e.x"),
      "curl -d a⟨U+200B⟩b ⟨U+2066⟩x⟨U+2069⟩ https://e.x",
    );
    assert.equal(shownKey("ask: run\u0007 it"), "ask: run⟨U+0007⟩ it");
    assert.equal(shownKey("git push origin main"), "git push origin main");
  });

  it("shows each command of a multi-line key on a line of its own, marked", () => {
    assert.deepEqual(shownKey("npm test\ngit push origin main").split("\n"), [
      "npm test⏎",
      "git push origin main",
    ]);
    assert.equal(shownKey("a\r\nb"), "a⟨U+000D⟩⏎\nb");
  });

  it("names a literal newline mark, so only a newline shows as one", () => {
    assert.equal(shownKey("echo ⏎ git push"), "echo ⟨U+23CE⟩ git push");
  });
});
