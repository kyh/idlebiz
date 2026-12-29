import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { callsIn, parityProblems } from "./surface-parity.ts";

const REASON = "A reason long enough to read.";

const everything = parityProblems({}, []).map((problem) => problem.split(" ")[0] ?? "");

const without = (left: string) => everything.filter((name) => name !== left);

describe("parityProblems", () => {
  it("knows each of the contract's procedures, its event stream among them", () => {
    assert.ok(everything.includes("tasks.answer"));
    assert.ok(everything.includes("events"));
    assert.deepEqual(parityProblems({}, everything), []);
  });

  it("names a procedure the surface lacks, until a gap says why", () => {
    assert.deepEqual(parityProblems({}, without("bets.kill")), [
      "bets.kill is in the contract and not here. Add it, or give the reason in gaps.",
    ]);
    assert.deepEqual(parityProblems({ "bets.kill": REASON }, without("bets.kill")), []);
  });

  it("names a gap that has closed, or gives no reason", () => {
    assert.deepEqual(parityProblems({ "bets.kill": REASON }, everything), [
      "bets.kill is here now. Remove it from gaps.",
    ]);
    assert.deepEqual(parityProblems({ "bets.kill": "todo" }, without("bets.kill")), [
      "bets.kill needs a real reason.",
    ]);
  });
});

it("finds what a client's source calls, and not the cache keys it builds", () => {
  const source = `
    useQuery(orpc.contacts.list.queryOptions());
    invalidate({ queryKey: orpc.bets.key() });
    await api.tasks.answer({ answer, taskId });
    await api.app
      .fault({ message });
    await apiOf(io).team.post({ text });
    const events = await api.events();
  `;

  assert.deepEqual(callsIn(source).toSorted(), [
    "app.fault",
    "contacts.list",
    "events",
    "tasks.answer",
    "team.post",
  ]);
});
