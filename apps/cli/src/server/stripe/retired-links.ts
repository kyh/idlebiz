import { unreachable } from "@repo/domain/errors";
import type { Speaker } from "@repo/domain/domain";
import { postToRoom } from "../company/room.ts";
import { report } from "../lib/report.ts";
import { raiseOrderCard } from "../orders/card.ts";
import { stopRetiredSubscriptions } from "../orders/subscribers.ts";
import * as store from "../store/store.ts";
import { STRIPE_SECRET_KEY } from "../vault/names.ts";
import { getSecret, hasSecret } from "../vault/vault.ts";
import type { CompanyLink } from "./link-record.ts";
import { switchOffPaymentLink } from "./links.ts";

const office: Speaker = { kind: "office" };

const leaveOn = (held: CompanyLink, why: string) => {
  const { link } = held;
  const named = `${JSON.stringify(link.name)} (${link.url})`;

  if (link.livemode) {
    const sells =
      held.kind === "print"
        ? "it takes money, and each order paid through it still goes to Printful"
        : "it takes money";

    raiseOrderCard(
      { kind: "link-left-on", linkId: link.id },
      {
        action: `Switch off ${named}, a payment link of retired ${link.productId}, in Stripe's dashboard`,
        draft: null,
        instructions: `${link.productId} is retired, but Stripe would not switch off its payment link ${link.id} for IdleBiz: ${why}. Until it is off, ${sells}. In Stripe's dashboard, open Payment links, find ${link.id} and deactivate it. Press Done once it is off.`,
      },
    );
  } else {
    postToRoom(
      office,
      `🧪 Test payment link ${named} of retired ${link.productId} stays on: ${why}.`,
    );
  }

  store.setLinkState(held, { kind: "left-on", why });
};

const MAX_SWITCH_OFF_TRIES = 10;

const switchOff = async (held: CompanyLink, key: string | null) => {
  const { link } = held;

  try {
    if (key === null) {
      leaveOn(held, "IdleBiz has no Stripe key");

      return;
    }

    const done = await switchOffPaymentLink(key, link.id);

    switch (done.kind) {
      case "off": {
        store.setLinkState(held, { at: Date.now(), by: "idlebiz", kind: "switched-off" });
        postToRoom(
          office,
          `🔌 Switched off ${JSON.stringify(link.name)}, a payment link of retired ${link.productId}: it takes no new money.`,
        );
        break;
      }

      case "refused": {
        leaveOn(held, done.reason);
        break;
      }

      case "unanswered": {
        const tries = (link.state.kind === "retrying" ? link.state.tries : 0) + 1;

        if (tries >= MAX_SWITCH_OFF_TRIES) {
          leaveOn(held, `Stripe did not answer ${tries} times (${done.reason})`);
        } else {
          store.setLinkState(held, { kind: "retrying", tries, why: done.reason });
        }

        break;
      }

      default: {
        return unreachable(done);
      }
    }
  } catch (error) {
    report(`payment link ${link.id}`, error);
  }
};

const sweepRetiredLinks = async () => {
  if (store.getCompany() === null) {
    return;
  }

  const key = getSecret(STRIPE_SECRET_KEY);

  if (key === null && hasSecret(STRIPE_SECRET_KEY)) {
    return;
  }

  const due = store
    .paymentLinks()
    .filter(
      ({ link }) =>
        (link.state.kind === "selling" || link.state.kind === "retrying") &&
        store.isRetiredProduct(link.productId),
    );

  for (const held of due) {
    await switchOff(held, key);
  }

  await stopRetiredSubscriptions(key);
};

const sweepReported = async (after: Promise<void>) => {
  await after;

  try {
    await sweepRetiredLinks();
  } catch (error) {
    report("retired links", error);
  }
};

let lastSweep: Promise<void> = Promise.resolve();

/**
 * Switch off, with the founder's key here in main, every payment link a retired product still
 * sells through, so it takes no new money, and stop its subscriptions renewing; what it already
 * took still counts and still ships.
 * Retirement asks, and so does every pulse, which finishes what a quit cut short. Each sweep
 * waits for the last, so two never ask Stripe about one link at once. Never rejects.
 */
export const switchOffRetiredLinks = () => {
  lastSweep = sweepReported(lastSweep);

  return lastSweep;
};
