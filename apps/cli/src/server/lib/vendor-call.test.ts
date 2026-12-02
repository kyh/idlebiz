import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { HttpError } from "./http.ts";
import { answering } from "./vendor-call.ts";

const says = (error: HttpError) => `the vendor answered ${error.status}`;

const answeredWith = (status: number) => () =>
  Promise.reject(new HttpError(status, "https://api.vendor.test/v1/thing", new Headers()));

const unreached = () => Promise.reject(new TypeError("fetch failed"));

const drifted = () => z.object({ id: z.string() }).parse({ identifier: "thing_1" });

describe("a vendor's call", () => {
  it("answers what the vendor sent", async () => {
    assert.deepEqual(await answering("Vendor", "thing", () => Promise.resolve(7), says), {
      kind: "ok",
      value: 7,
    });
  });

  for (const { answer, status } of [
    { answer: { kind: "refused", reason: "the vendor answered 401", status: 401 }, status: 401 },
    { answer: { kind: "refused", reason: "the vendor answered 403", status: 403 }, status: 403 },
    { answer: { kind: "missing", reason: "the vendor answered 404" }, status: 404 },
    { answer: { kind: "rejected", reason: "the vendor answered 422" }, status: 422 },
    { answer: { kind: "down", reason: "the vendor answered 429" }, status: 429 },
    { answer: { kind: "down", reason: "the vendor answered 503" }, status: 503 },
  ]) {
    it(`sorts a ${status} in the vendor's words, and reports nothing`, async (t) => {
      const logged = t.mock.method(console, "error");
      assert.deepEqual(await answering("Vendor", "thing", answeredWith(status), says), answer);
      assert.equal(logged.mock.callCount(), 0);
    });
  }

  it("answers a call that reached nobody as down", async () => {
    assert.deepEqual(await answering("Vendor", "thing", unreached, says), {
      kind: "down",
      reason: "fetch failed",
    });
  });

  it("reports an answer its schema refuses once, under the call, and answers it as down", async (t) => {
    const logged = t.mock.method(console, "error");

    assert.deepEqual(await answering("Vendor", "thing", drifted, says), {
      kind: "down",
      reason:
        "Vendor answered in a shape IdleBiz does not read, which a change on Vendor's side causes; try again later",
    });
    assert.deepEqual(
      logged.mock.calls.map(({ arguments: [label, detail] }) => [
        String(label),
        detail instanceof z.ZodError,
      ]),
      [["[Vendor thing]", true]],
    );
  });
});
