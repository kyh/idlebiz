import { formatCents } from "@repo/domain/format";
import { unreachable } from "@repo/domain/errors";
import { noteCompanyEvent } from "../company/events.ts";
import { postToRoom } from "../company/room.ts";
import { report } from "../lib/report.ts";
import { deliverEmail, emailCredential } from "../mail/email.ts";
import type { EmailCredential, OutgoingMail } from "../mail/email.ts";
import * as store from "../store/store.ts";
import { describeOrder, raiseOrderCard } from "./card.ts";
import type { BuyerMail, LinkOrder } from "./order.ts";
import { openUnlockPage } from "./unlock-page.ts";
import type { UnlockAnswer } from "./unlock-page.ts";

const TELL_LEAD_AT = 3;

/** How many tracking beats a mail is tried on before the founder is handed it: about a day of the app running. */
export const MAX_MAIL_TRIES = 144;

/** Ask the founder to connect the company's email when a buyer waits on a mail it cannot send. */
export const cardUnlessEmail = () => {
  if (emailCredential() !== null) {
    return;
  }

  raiseOrderCard(
    { kind: "pump", reason: "no-email" },
    {
      action: "Set up the company's email in the Setup window",
      draft: null,
      instructions:
        "A buyer paid, and IdleBiz mails each buyer how to get what they bought, which is their only way back in from another device. The company has no email yet: connect Resend and name its address in the Setup window (⚙ Settings), then press Done. The mails that wait go out on their own.",
    },
  );
};

const renewalOf = (order: LinkOrder) => {
  if (order.subscription === undefined) {
    return [];
  }

  const link = store.getChargeLink(order.subscription.linkId);

  return link?.subscription === undefined
    ? ["It renews on its own until you cancel it."]
    : [
        `It renews at ${formatCents(link.cents)} every ${link.subscription.every}. To change your card or cancel, sign in with this email address:\n${link.subscription.manageUrl}`,
      ];
};

const mailOf = (order: LinkOrder, inbox: string | null): OutgoingMail => {
  const seller = store.getProduct(order.productId)?.name ?? store.requireCompany().name;

  const paragraphs = [
    `Thanks for buying "${order.name}" from ${seller}. You paid ${formatCents(order.collectedCents)}.`,
    ...(order.access === undefined
      ? []
      : [
          `Open it here, on any device:\n${order.access}`,
          "Keep this email: that link is your way back in, and anyone who has it can use it.",
        ]),
    ...(order.delivery === null
      ? []
      : ["A person sends what you bought to this email address, so give it a little time."]),
    ...renewalOf(order),
    ...(inbox === null ? [] : ["If anything is wrong, reply to this email."]),
  ];

  return {
    subject: `Your purchase: ${order.name}`,
    text: paragraphs.join("\n\n"),
    to: order.email === null ? [] : [order.email],
  };
};

const giveUp = (order: LinkOrder, why: string) => {
  raiseOrderCard(
    { kind: "order", orderId: order.id, trouble: "its buyer was not mailed" },
    {
      action: `Email ${order.email ?? "the buyer"} how to get what they bought`,
      draft: mailOf(order, null).text,
      instructions: `${describeOrder(order)}. IdleBiz could not mail them: ${why}. Send them the text above yourself, or refund them in Stripe. Press Done once it is settled.`,
    },
  );
  store.updateLinkOrder(order.id, { mail: { kind: "failed", why } });
};

const tellLead = (order: LinkOrder, why: string) => {
  const text = `🚪 A buyer paid for ${JSON.stringify(order.name)} on ${order.productId} and can't get in: opening their link, ${why}. Fix the page the payment link sends buyers to and deploy it: IdleBiz mails them their link once it opens.`;
  postToRoom({ kind: "office" }, text);
  noteCompanyEvent({
    at: Date.now(),
    id: `unlock:${order.productId}:${new Date().toISOString().slice(0, 10)}`,
    kind: "sale",
    productId: order.productId,
    text,
  });
};

const opensFor = async (order: LinkOrder, tries: number): Promise<UnlockAnswer> => {
  if (order.access === undefined) {
    return { kind: "opens" };
  }

  const page = await openUnlockPage(order.access, true);

  if (page.kind === "broken" && tries + 1 === TELL_LEAD_AT) {
    tellLead(order, page.why);
  }

  return page;
};

const tryAgain = (order: LinkOrder, tries: number, opened: boolean, why: string) => {
  if (tries >= MAX_MAIL_TRIES) {
    giveUp(order, why);
  } else {
    store.updateLinkOrder(order.id, { mail: { kind: "due", opened, tries } });
  }
};

const mailBuyer = async (
  order: LinkOrder,
  { opened, tries }: Extract<BuyerMail, { kind: "due" }>,
  credential: EmailCredential | null,
) => {
  if (credential === null && opened) {
    return;
  }

  const page = await opensFor(order, tries);

  if (page.kind === "broken") {
    tryAgain(order, tries + 1, false, `opening their link, ${page.why}`);

    return;
  }

  if (credential === null) {
    store.updateLinkOrder(order.id, { mail: { kind: "due", opened: true, tries } });

    return;
  }

  const sent = await deliverEmail(credential, mailOf(order, credential.inbox), "office");

  switch (sent.kind) {
    case "sent":
    case "repeat": {
      store.updateLinkOrder(order.id, { mail: { at: Date.now(), kind: "sent" } });
      postToRoom(
        { kind: "office" },
        `📧 Mailed ${order.email ?? "a buyer"} how to get ${JSON.stringify(order.name)}, which they bought.`,
      );

      return;
    }

    case "down": {
      tryAgain(order, tries + 1, true, sent.reason);

      return;
    }

    case "refused": {
      giveUp(order, sent.reason);

      return;
    }

    default: {
      return unreachable(sent);
    }
  }
};

/**
 * Mail each buyer who is still owed one how they get what they paid for, once the page their link
 * opens lets them in: a buyer who closed the tab, or comes back on another device, has no other
 * way. The founder's sign-off on the payment link covers it, since its words are main's own. While
 * the company has no email the page is still opened and every mail stays due, to go out once it has.
 */
export const mailBuyers = async () => {
  const credential = emailCredential();

  for (const order of store.listOrders()) {
    if (order.kind !== "link" || order.mail?.kind !== "due") {
      continue;
    }

    try {
      await mailBuyer(order, order.mail, credential);
    } catch (error) {
      report(`mail for order ${order.id}`, error);
    }
  }
};
