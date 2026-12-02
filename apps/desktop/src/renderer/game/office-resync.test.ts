import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Employee } from "@repo/domain/domain";
import { Arrivals, activityOf, onWaitingHeard, resyncOf } from "./office-resync.ts";
import type { InOffice } from "./office-resync.ts";

const employee = (id: string, status: Employee["status"] = "idle") =>
  ({
    createdAt: 0,
    deskIndex: 0,
    id,
    instructionsDigest: null,
    lastRunMetrics: null,
    lastShip: null,
    name: id,
    persona: "",
    role: "engineer",
    runner: "claude",
    session: null,
    spriteSeed: id,
    status,
    title: "Engineer",
  }) satisfies Employee;

const settled = (id: string, activity: InOffice["activity"] = "idle") =>
  ({
    activity,
    id,
    phase: "settled",
  }) satisfies InOffice;

const nobody: ReadonlySet<string> = new Set();

describe("onWaitingHeard", () => {
  it("brings to their desk whoever an ask waits on, though a read from before it said otherwise", () => {
    assert.equal(onWaitingHeard("idle", true), "blocked");
  });

  it("frees whoever no ask waits on any more, and leaves a run and who already agrees alone", () => {
    assert.equal(onWaitingHeard("blocked", false), "idle");
    assert.equal(onWaitingHeard("working", true), null);
    assert.equal(onWaitingHeard("working", false), null);
    assert.equal(onWaitingHeard("blocked", true), null);
    assert.equal(onWaitingHeard("idle", false), null);
  });

  it("puts whoever it sets where activityOf would, as boot and a resync do", () => {
    for (const waiting of [true, false]) {
      assert.equal(onWaitingHeard("idle", waiting) ?? "idle", activityOf("idle", waiting));
      assert.equal(onWaitingHeard("blocked", waiting) ?? "blocked", activityOf("idle", waiting));
    }
  });
});

describe("resyncOf", () => {
  it("walks in who main has and the office lacks, and out who main released", () => {
    const { arrive, leave, set } = resyncOf(
      [settled("lead"), settled("bob")],
      [employee("lead"), employee("mae")],
      nobody,
    );

    assert.deepEqual(arrive, [employee("mae")]);
    assert.deepEqual(leave, ["bob"]);
    assert.deepEqual(set, []);
  });

  it("lets someone already on their way out go", () => {
    const leaving: InOffice = { activity: "idle", id: "bob", phase: "leaving" };
    assert.deepEqual(resyncOf([leaving], [], nobody), { arrive: [], leave: [], set: [] });
  });

  it("sets only who does something other than main says", () => {
    const { set } = resyncOf(
      [settled("lead", "idle"), settled("mae", "working"), settled("kai", "working")],
      [employee("lead", "working"), employee("mae", "idle"), employee("kai", "working")],
      nobody,
    );

    assert.deepEqual(set, [
      ["lead", "working"],
      ["mae", "idle"],
    ]);
  });

  it("sits someone whose ask waits at their desk, and frees them once none does", () => {
    const office = [settled("lead", "idle"), settled("mae", "blocked")];
    const roster = [employee("lead"), employee("mae")];
    assert.deepEqual(resyncOf(office, roster, new Set(["lead", "mae"])).set, [["lead", "blocked"]]);
    assert.deepEqual(resyncOf(office, roster, nobody).set, [["mae", "idle"]]);
  });
});

describe("activityOf", () => {
  it("puts a run of theirs over an ask of theirs, as the run's own events do", () => {
    assert.equal(activityOf("working", true), "working");
    assert.equal(activityOf("idle", true), "blocked");
    assert.equal(activityOf("idle", false), "idle");
  });
});

describe("someone on the way in", () => {
  it("comes in doing what a run did while their sheet loaded, not what the roster said", () => {
    const arrivals = new Arrivals();
    arrivals.expect("mae");

    assert.equal(arrivals.hear("mae", "working"), true);
    assert.equal(arrivals.arrived("mae", "idle"), "working");
    arrivals.forget("mae");
    assert.equal(arrivals.hear("mae", "idle"), false);
  });

  it("comes in as the roster says when nothing was heard meanwhile", () => {
    const arrivals = new Arrivals();
    arrivals.expect("mae");

    assert.equal(arrivals.arrived("mae", "blocked"), "blocked");
  });

  it("stays on the way until every spawn of theirs ends, though the first fails", () => {
    const arrivals = new Arrivals();
    arrivals.expect("mae");
    arrivals.expect("mae");
    arrivals.forget("mae");

    assert.equal(arrivals.hear("mae", "working"), true);
    assert.equal(arrivals.arrived("mae", "idle"), "working");
    arrivals.forget("mae");
    assert.equal(arrivals.hear("mae", "idle"), false);
  });

  it("comes in idle when the ask they made on the way was answered", () => {
    const arrivals = new Arrivals();
    arrivals.expect("mae");
    arrivals.hear("mae", "blocked");
    arrivals.unblock("mae");

    assert.equal(arrivals.arrived("mae", "blocked"), "idle");
  });

  it("hears nothing of someone not on the way, or whose spawn ended without them", () => {
    const arrivals = new Arrivals();
    arrivals.expect("mae");
    arrivals.forget("mae");

    assert.equal(arrivals.hear("mae", "working"), false);
    assert.equal(arrivals.hear("lead", "working"), false);
  });
});
