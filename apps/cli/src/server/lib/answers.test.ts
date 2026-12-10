import { ORPCError } from "@orpc/server";
import { ValidationError } from "@orpc/contract";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { RefusalError } from "../refusal.ts";
import { answerOf } from "./answers.ts";

const seatCap = "the office is at its 12-seat cap";

describe("the answer to a call that threw", () => {
  it("turns a refusal into the store's bare sentence, and reports nothing", (t) => {
    const log = t.mock.method(console, "error");
    const answer = answerOf(new RefusalError(seatCap), "employees.direct");
    assert.ok(answer instanceof ORPCError);
    assert.equal(answer.code, "CONFLICT");
    assert.equal(answer.message, seatCap);
    assert.equal(log.mock.callCount(), 0);
  });

  it("answers a fault with its message too, and reports it", (t) => {
    const log = t.mock.method(console, "error");
    const fault = new Error("EACCES: permission denied");
    const answer = answerOf(fault, "save.openFolder");
    assert.equal(answer.code, "INTERNAL_SERVER_ERROR");
    assert.equal(answer.message, fault.message);
    assert.deepEqual(
      log.mock.calls.map(({ arguments: [label, detail] }) => [String(label), detail === fault]),
      [["[rpc]", true]],
    );
  });

  it("passes an answer oRPC already worded as it is", () => {
    const missing = new ORPCError("NOT_FOUND", { message: "no such procedure" });
    assert.equal(answerOf(missing, "nowhere"), missing);
  });
});

describe("an input its schema refuses", () => {
  const post = z.object({ text: z.string().min(1).max(2000) });

  const refusalOf = (text: string | number) => {
    const parsed = post["~standard"].validate({ text });

    if (parsed instanceof Promise || parsed.issues === undefined) {
      throw new Error("the schema took it");
    }

    const invalid = new ValidationError({
      invalidData: { text },
      issues: parsed.issues,
      message: "Input validation failed",
    });

    return answerOf(new ORPCError("BAD_REQUEST", { cause: invalid }), "team.post");
  };

  it("tells the founder the limit text went over, and reports nothing", (t) => {
    const log = t.mock.method(console, "error");
    const answer = refusalOf("x".repeat(2100));
    assert.equal(answer.code, "CONFLICT");
    assert.equal(answer.message, "Keep it to 2000 characters or fewer.");
    assert.equal(log.mock.callCount(), 0);
  });

  it("answers any other misfit as a fault, and reports it", (t) => {
    const log = t.mock.method(console, "error");
    const answer = refusalOf(7);
    assert.equal(answer.code, "BAD_REQUEST");
    assert.match(answer.message, /^\[rpc:team\.post\] input validation failed/u);
    assert.equal(log.mock.callCount(), 1);
  });
});
