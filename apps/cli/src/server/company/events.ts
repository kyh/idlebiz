import {
  EMPTY_FEED,
  EventFeedSchema,
  carried,
  noteEvent,
  wakeDue,
  woken,
} from "@repo/domain/company-events";
import type { CompanyEvent } from "@repo/domain/company-events";
import type { Product } from "@repo/domain/domain";
import { postToRoom } from "./room.ts";
import { readJsonFile, writeJsonFile } from "../lib/fs.ts";
import { report } from "../lib/report.ts";
import { eventFeedFile } from "../paths.ts";
import * as store from "../store/store.ts";
import { renewVercelToken, vercelTokenOf } from "../vercel/product-project.ts";
import { latestDeployment } from "../vercel/projects.ts";

const FAILED_DEPLOY_STATES = new Set(["ERROR", "CANCELED"]);

/** How often each product's latest production deploy is read for a failure. */
export const DEPLOYS_READ_MS = 5 * 60_000;

const feed = () => readJsonFile(eventFeedFile(), EventFeedSchema) ?? EMPTY_FEED;

/** Keep `event` waiting on the team, once: a source that reports it again is not heard twice. */
export const noteCompanyEvent = (event: CompanyEvent) => {
  if (store.getCompany() === null) {
    return;
  }

  const before = feed();
  const after = noteEvent(before, event);

  if (after !== before) {
    writeJsonFile(eventFeedFile(), after);
  }
};

/**
 * Wake the lead for the events waiting on the team, when they may at `now`: `file` files the run
 * that carries them. They leave the feed only after it, so a crash or a failed write between tells
 * the lead twice, never not at all. The wake is counted before it, so a failing one keeps the cooldown.
 */
export const wakeForEvents = (now: number, file: (events: readonly CompanyEvent[]) => void) => {
  const due = feed();

  if (!wakeDue(due, now)) {
    return;
  }

  writeJsonFile(eventFeedFile(), woken(due, now));
  file(due.pending);
  writeJsonFile(eventFeedFile(), carried(feed(), due.pending));
};

/** How many events wait on the team: the page shows it beside the plan. */
export const waitingEvents = () => feed().pending.length;

const RENEWALS_UNPROVEN = 2;

const renewedUnproven = new Map<string, number>();

const renewAgain = async (product: Product, spent: string) => {
  const renewed = renewedUnproven.get(product.id) ?? 0;

  if (renewed >= RENEWALS_UNPROVEN) {
    return;
  }

  const answer = await renewVercelToken(product, spent);

  if (answer.kind === "renewed") {
    renewedUnproven.set(product.id, renewed + 1);
  }

  if (answer.kind === "failed") {
    report(`Vercel token of ${product.id}`, new Error(answer.reason));
  }
};

const renewing = new Set<string>();
let renewals: Promise<void> = Promise.resolve();

const renewInBackground = (product: Product, spent: string) => {
  if (renewing.has(product.id)) {
    return;
  }

  renewing.add(product.id);
  const before = renewals;

  renewals = (async () => {
    await before;

    try {
      await renewAgain(product, spent);
    } catch (error) {
      report(`Vercel token of ${product.id}`, error);
    } finally {
      renewing.delete(product.id);
    }
  })();
};

/** When every token renewal under way has ended: none saves a token after that. */
export const tokenRenewalsEnded = () => renewals;

/**
 * Report each product's latest production deploy that failed, once, to the room and the feed. A
 * token Vercel turns away here is renewed, since every other read of the product goes quiet with
 * it. The watch does not wait for that, and products take turns, so what the founder asks of
 * Stripe's CLI waits behind one call at most. A renewal that fails is tried again at the next
 * watch. One that works is not repeated more than twice (the token Stripe holds, then a new one)
 * until Vercel takes one, so a project closed to every token is not sent new ones for good.
 */
export const watchDeploys = async () => {
  if (store.getCompany() === null) {
    return;
  }

  for (const product of store.listProducts()) {
    const token = vercelTokenOf(product.id);

    if (product.vercel === null || token === null) {
      continue;
    }

    try {
      const read = await latestDeployment(product.vercel, token);

      if (read.kind === "refused") {
        renewInBackground(product, token);
      }

      if (read.kind === "deployed" || read.kind === "none") {
        renewedUnproven.delete(product.id);
      }

      if (read.kind !== "deployed" || !FAILED_DEPLOY_STATES.has(read.deployment.state)) {
        continue;
      }

      const id = `deploy:${product.vercel.projectId}:${read.deployment.createdAt}`;

      if (feed().seen.includes(id)) {
        continue;
      }

      const text = `❌ ${product.name}'s latest production deploy ${read.deployment.state === "ERROR" ? "failed" : "was canceled"} (${read.deployment.url}): the live site still serves the deploy before it.`;
      postToRoom({ kind: "office" }, text);
      noteCompanyEvent({ at: Date.now(), id, kind: "deploy-failed", productId: product.id, text });
    } catch (error) {
      report(`deploy watch of ${product.id}`, error);
    }
  }
};
