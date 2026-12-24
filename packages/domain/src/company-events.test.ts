import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EMPTY_FEED,
  EVENT_WAKE_COOLDOWN_MS,
  EVENT_WAKES_PER_HOUR,
  PENDING_MAX,
  carried,
  noteEvent,
  wakeDue,
  woken,
} from "./company-events.ts";
import type { CompanyEvent, EventFeed } from "./company-events.ts";

const sale = (id: string, at = 0): CompanyEvent => ({
  at,
  id,
  kind: "sale",
  productId: "gizmo",
  text: `Sold ${id}`,
});

describe("noteEvent", () => {
  it("keeps a new event waiting, and an event heard of before only once", () => {
    const once = noteEvent(EMPTY_FEED, sale("a"));
    const twice = noteEvent(carried(woken(once, 0), once.pending), sale("a"));

    assert.deepEqual(
      once.pending.map((e) => e.id),
      ["a"],
    );
    assert.deepEqual(twice.pending, []);
  });

  it("keeps the events a wake is for waiting until a run carries them, and any that landed since", () => {
    const wake = woken(noteEvent(EMPTY_FEED, sale("a")), 0);
    const later = noteEvent(wake, sale("b"));

    assert.deepEqual(wake.pending, [sale("a")]);
    assert.deepEqual(carried(later, wake.pending).pending, [sale("b")]);
  });

  it("drops the oldest waiting event past the most that wait", () => {
    let feed: EventFeed = EMPTY_FEED;

    for (let i = 0; i <= PENDING_MAX; i += 1) {
      feed = noteEvent(feed, sale(String(i)));
    }

    assert.equal(feed.pending.length, PENDING_MAX);
    assert.equal(feed.pending[0]?.id, "1");
  });
});

describe("wakeDue", () => {
  it("wakes for waiting events, never for none", () => {
    assert.equal(wakeDue(EMPTY_FEED, 0), false);
    assert.equal(wakeDue(noteEvent(EMPTY_FEED, sale("a")), 0), true);
  });

  it("waits out the cooldown after a wake, then wakes again", () => {
    const after = noteEvent(woken(EMPTY_FEED, 1_000_000), sale("b"));

    assert.equal(wakeDue(after, 1_000_000 + EVENT_WAKE_COOLDOWN_MS - 1), false);
    assert.equal(wakeDue(after, 1_000_000 + EVENT_WAKE_COOLDOWN_MS), true);
  });

  it("wakes no more than the hour allows, however many events land", () => {
    let feed: EventFeed = EMPTY_FEED;
    let now = 10_000_000;

    for (let i = 0; i < EVENT_WAKES_PER_HOUR; i += 1) {
      feed = woken(noteEvent(feed, sale(`w${i}`)), now);
      now += EVENT_WAKE_COOLDOWN_MS;
    }

    feed = noteEvent(feed, sale("late"));
    assert.equal(wakeDue(feed, now), false);
    assert.equal(wakeDue(feed, now + 3_600_000), true);
  });
});
