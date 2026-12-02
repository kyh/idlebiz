import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyDigest, foldDigest } from "./digest.ts";
import type { BlockedAsk } from "@repo/domain/domain";

const inRun = { employeeId: "priya", runId: "r1", taskId: "t1" };

const asked = (ask: BlockedAsk) =>
  foldDigest(emptyDigest(0), { ...inRun, createdAt: 1, kind: "run.ask", payload: { ask } });

describe("folding the digest", () => {
  it("counts every ship but keeps only the lines its window lists", () => {
    let d = emptyDigest(0);

    for (let i = 0; i < 12; i += 1) {
      d = foldDigest(d, { ...inRun, createdAt: i, kind: "ship", message: `ship ${i}` }) ?? d;
    }

    assert.equal(d.shipped, 12);
    assert.deepEqual(d.ships, ["ship 7", "ship 8", "ship 9", "ship 10", "ship 11"]);
  });

  it("sums runs and what they cost", () => {
    const done = { kind: "done" } as const;

    const once = foldDigest(emptyDigest(0), {
      ...inRun,
      createdAt: 1,
      kind: "run.end",
      payload: { costUsd: 0.25, outcome: done, settled: "done", summary: "" },
    });

    const twice =
      once &&
      foldDigest(once, {
        ...inRun,
        createdAt: 2,
        kind: "run.end",
        payload: { costUsd: 0.5, outcome: done, settled: "done", summary: "" },
      });

    assert.partialDeepStrictEqual(twice, { runs: 2, spentUsd: 0.75 });
  });

  it("counts the actions handed to the founder, not their questions", () => {
    assert.partialDeepStrictEqual(
      asked({
        action: "Buy acme.dev",
        draft: null,
        instructions: "Any registrar.",
        type: "action",
      }),
      { actions: 1 },
    );
    assert.equal(asked({ question: "Monthly or yearly?", type: "question" }), null);
  });

  it("leaves alone what it does not count", () => {
    assert.equal(
      foldDigest(emptyDigest(0), { ...inRun, createdAt: 1, kind: "message", message: "hi" }),
      null,
    );
  });
});
