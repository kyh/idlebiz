import { oc, type } from "@orpc/contract";
import type { Contact } from "@repo/domain/contacts";

export const contactsContract = {
  list: oc.output(type<Contact[]>()),
};
