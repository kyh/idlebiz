import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shellWords } from "../test-support/shell-words.ts";
import { shellQuote } from "./shell-quote.ts";

describe("shellQuote", () => {
  for (const value of [
    "plain",
    "two words",
    `{"question":"Can't we ship?"}`,
    "it's $HOME, `pwd` and \\n",
    "'",
    "",
  ]) {
    it(`hands a shell ${JSON.stringify(value)} back as one word`, () => {
      assert.deepEqual(shellWords(`echo ${shellQuote(value)}`), ["echo", value]);
    });
  }
});
