import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { keyedAt } from "./use-keyed-state.ts";

describe("useKeyedState's stored value", () => {
  it("is kept for a render under the key it was stored under", () => {
    const stored = { key: "team:cast", value: 1 };
    assert.equal(keyedAt(stored, "team:cast", 0), stored);
  });

  it("starts over under a new key", () => {
    assert.deepEqual(keyedAt({ key: "team:cast", value: 1 }, "team:casting", 0), {
      key: "team:casting",
      value: 0,
    });
  });

  it("starts over on a return to an earlier key with no set in between", () => {
    const away = keyedAt({ key: "team:cast", value: 1 }, "team:casting", 0);
    assert.deepEqual(keyedAt(away, "team:cast", 0), { key: "team:cast", value: 0 });
  });
});
