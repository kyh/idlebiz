import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setupProgress } from "./setup-progress.ts";

const NONE = { email: false, neon: false, stripe: false, vercel: false };

describe("setupProgress", () => {
  it("names what the company can't do yet, hosting first, then selling", () => {
    assert.equal(setupProgress(NONE).verdict, "it can build, but not ship");
    assert.equal(setupProgress({ ...NONE, vercel: true }).verdict, "it can ship, but not sell");
    assert.equal(
      setupProgress({ ...NONE, stripe: true, vercel: true }).verdict,
      "it runs, with gaps",
    );
  });

  it("counts four steps and calls all four fully autonomous", () => {
    const all = setupProgress({ email: true, neon: true, stripe: true, vercel: true });

    assert.deepEqual([all.done, all.total, all.verdict], [4, 4, "fully autonomous"]);
  });
});
