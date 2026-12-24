import { noteCompanyEvent } from "../company/events.ts";
import { touchContact } from "../mail/contacts.ts";

/** Tell the lead someone paid, and keep the buyer among the company's contacts. */
export const noteSale = (
  orderId: string,
  productId: string,
  text: string,
  email: string | null,
) => {
  const at = Date.now();
  noteCompanyEvent({ at, id: `sale:${orderId}`, kind: "sale", productId, text });

  if (email !== null) {
    touchContact(email, "bought", at, productId);
  }
};
