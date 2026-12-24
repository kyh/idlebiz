import { z } from "zod";

const COMPANY_EVENT_KINDS = ["sale", "deploy-failed", "mail"] as const;

export const CompanyEventSchema = z.object({
  at: z.number(),
  /** What tells one event from another, so a source read twice reports it once. */
  id: z.string().min(1),
  kind: z.enum(COMPANY_EVENT_KINDS),
  productId: z.string().nullable(),
  text: z.string().min(1).max(2000),
});

export type CompanyEvent = z.infer<typeof CompanyEventSchema>;

/** The events waiting on the team, the ids already heard of, and when the lead was last woken for them. */
export const EventFeedSchema = z.object({
  pending: z.array(CompanyEventSchema),
  seen: z.array(z.string()),
  wakes: z.array(z.number()),
});

export type EventFeed = z.infer<typeof EventFeedSchema>;

export const EMPTY_FEED = { pending: [], seen: [], wakes: [] } satisfies EventFeed;

/** The most events that wait for one wake: older ones drop, since the newest say most. */
export const PENDING_MAX = 30;

const SEEN_MAX = 500;

/** How long after one wake the next may come: events landing meanwhile wait and wake the lead together. */
export const EVENT_WAKE_COOLDOWN_MS = 10 * 60_000;

/** The most wakes in any hour, so a flood of events cannot bill a run each. */
export const EVENT_WAKES_PER_HOUR = 4;

const HOUR_MS = 3_600_000;

/** The feed with `event` waiting on the team, or as it was when the event was already heard of. */
export const noteEvent = (feed: EventFeed, event: CompanyEvent): EventFeed => {
  if (feed.seen.includes(event.id)) {
    return feed;
  }

  return {
    pending: [...feed.pending, event].slice(-PENDING_MAX),
    seen: [...feed.seen, event.id].slice(-SEEN_MAX),
    wakes: feed.wakes,
  };
};

/**
 * Whether the waiting events may wake the lead at `now`: there are some, the last wake is past
 * its cooldown, and the hour has room for another.
 */
export const wakeDue = (feed: EventFeed, now: number) => {
  if (feed.pending.length === 0) {
    return false;
  }

  const lastHour = feed.wakes.filter((at) => now - at < HOUR_MS);
  const last = lastHour.length === 0 ? null : Math.max(...lastHour);

  return (
    lastHour.length < EVENT_WAKES_PER_HOUR &&
    (last === null || now - last >= EVENT_WAKE_COOLDOWN_MS)
  );
};

/** The feed once its waiting events wake the lead at `now`: the wake is counted, and they wait until a run carries them. */
export const woken = (feed: EventFeed, now: number): EventFeed => ({
  ...feed,
  wakes: [...feed.wakes.filter((at) => now - at < HOUR_MS), now],
});

/** The feed once a run carries `events`: they no longer wait. */
export const carried = (feed: EventFeed, events: readonly CompanyEvent[]): EventFeed => {
  const ids = new Set(events.map((event) => event.id));

  return { ...feed, pending: feed.pending.filter((event) => !ids.has(event.id)) };
};
