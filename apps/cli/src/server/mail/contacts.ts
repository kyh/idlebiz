import { z } from "zod";
import { ContactSchema } from "@repo/domain/contacts";
import type { Contact } from "@repo/domain/contacts";
import { readJsonFile, readJsonFileForUpdate, writeJsonFile } from "../lib/fs.ts";
import { guarded } from "../lib/report.ts";
import { contactsFile } from "../paths.ts";
import * as store from "../store/store.ts";

const TOUCH_KINDS = ["wrote", "mailed", "bought"] as const;

type TouchKind = (typeof TOUCH_KINDS)[number];

const MAX_CONTACTS = 2000;
const MAX_NOTES = 20;

const BookSchema = z.object({ contacts: z.array(ContactSchema) });

const ADDRESS = /<(?<address>[^<>\s]+@[^<>\s]+)>\s*$/u;
const BARE = /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/u;
const NAME = /^\s*"?(?<name>[^"<>]{1,80}?)"?\s*</u;

/** The address in a header's `Name <a@b.c>` or a bare `a@b.c`, lowercased; null when there is none. */
export const addressOf = (header: string) => {
  const address = (ADDRESS.exec(header)?.groups?.address ?? header).trim().toLowerCase();

  return BARE.test(address) ? address : null;
};

const nameOf = (header: string) => NAME.exec(header)?.groups?.name?.trim() ?? null;

const book = () => readJsonFile(contactsFile(), BookSchema)?.contacts ?? [];

const keep = (contacts: readonly Contact[]) => {
  const kept = contacts.toSorted((a, b) => b.lastSeen - a.lastSeen).slice(0, MAX_CONTACTS);
  writeJsonFile(contactsFile(), { contacts: kept });
};

const blank = (email: string, at: number) =>
  ({
    email,
    firstSeen: at,
    lastSeen: at,
    name: null,
    notes: [],
    product: null,
    touches: { bought: 0, mailed: 0, wrote: 0 },
  }) satisfies Contact;

const upsert = (email: string, at: number, change: (contact: Contact) => Contact) => {
  const contacts = readJsonFileForUpdate(contactsFile(), BookSchema)?.contacts ?? [];
  const found = contacts.find((c) => c.email === email) ?? blank(email, at);
  const others = contacts.filter((c) => c.email !== email);

  keep([...others, change({ ...found, lastSeen: Math.max(found.lastSeen, at) })]);
};

/**
 * Count one dealing with whoever `header` names, keeping the name it gives and the product it was
 * for. The dealing already happened, so a book that cannot be read or written is logged, not thrown.
 */
export const touchContact = (
  header: string,
  kind: TouchKind,
  at: number,
  product: string | null = null,
) => {
  const email = addressOf(header);

  if (email === null || store.getCompany() === null) {
    return;
  }

  guarded("contact book", () =>
    upsert(email, at, (contact) => ({
      ...contact,
      name: contact.name ?? nameOf(header),
      product: product ?? contact.product,
      touches: { ...contact.touches, [kind]: contact.touches[kind] + 1 },
    })),
  );
};

/** Keep a teammate's note on a person, and the name they give them. */
export const noteContact = (email: string, by: string, text: string, name: string | null) => {
  upsert(email, Date.now(), (contact) => ({
    ...contact,
    name: name ?? contact.name,
    notes: [...contact.notes, { at: Date.now(), by, text }].slice(-MAX_NOTES),
  }));
};

/** The people the company dealt with most lately, those `query` matches by address, name or note. */
export const listContacts = (query: string | null, limit: number) => {
  const needle = query?.toLowerCase() ?? null;

  return book()
    .filter(
      (c) =>
        needle === null ||
        c.email.includes(needle) ||
        (c.name?.toLowerCase().includes(needle) ?? false) ||
        c.notes.some((n) => n.text.toLowerCase().includes(needle)),
    )
    .toSorted((a, b) => b.lastSeen - a.lastSeen)
    .slice(0, limit);
};
