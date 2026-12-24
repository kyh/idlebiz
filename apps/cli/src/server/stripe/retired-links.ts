import { unreachable } from "@repo/domain/errors";
import type { Speaker } from "@repo/domain/domain";
import { postToRoom } from "../company/room.ts";
import { report } from "../lib/report.ts";
import { raiseOrderCard } from "../orders/card.ts";
import { stopRetiredSubscriptions } from "../orders/subscribers.ts";
import * as store from "../store/store.ts";
import { linkVendor } from "./link-record.ts";
import type { CompanyLink } from "./link-record.ts";
import { outOfReach, switchOffByHand, switchOffLink } from "./switch-off.ts";

const office: Speaker = { kind: "office" };

const leaveOn = (held: CompanyLink, why: string) => {
  const { link } = held;
  const vendor = linkVendor(held);
  const named = `${JSON.stringify(link.name)} (${link.url})`;

  if (link.livemode) {
    const sells =
      held.kind === "print"
        ? "it takes money, and each order paid through it still goes to Printful"
        : "it takes money";

    raiseOrderCard(
      { kind: "link-left-on", linkId: link.id },
      {
        action: `Switch off ${named}, a payment link of retired ${link.productId}, in ${vendor}'s dashboard`,
        draft: null,
        instructions: `${link.productId} is retired, but ${vendor} would not switch off its payment link ${link.id} for IdleBiz: ${why}. Until it is off, ${sells}. ${switchOffByHand(held)}. Press Done once it is off.`,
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

const switchOff = async (held: CompanyLink) => {
  const { link } = held;

  try {
    const done = await switchOffLink(held);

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
          leaveOn(held, `${linkVendor(held)} did not answer ${tries} times (${done.reason})`);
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

  const due = store
    .paymentLinks()
    .filter(
      (held) =>
        !outOfReach(linkVendor(held), held.link.livemode) &&
        (held.link.state.kind === "selling" || held.link.state.kind === "retrying") &&
        store.isRetiredProduct(held.link.productId),
    );

  for (const held of due) {
    await switchOff(held);
  }

  await stopRetiredSubscriptions();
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
 * waits for the last, so two never ask about one link at once. Never rejects.
 */
export const switchOffRetiredLinks = () => {
  lastSweep = sweepReported(lastSweep);

  return lastSweep;
};
