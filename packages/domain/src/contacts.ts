import { z } from "zod";

const NoteSchema = z.object({ at: z.number(), by: z.string(), text: z.string() });

/** One person the company has dealt with, as main keeps them from its mail and orders. */
export const ContactSchema = z.object({
  email: z.string(),
  firstSeen: z.number(),
  lastSeen: z.number(),
  name: z.string().nullable(),
  notes: z.array(NoteSchema),
  product: z.string().nullable(),
  touches: z.object({ bought: z.number(), mailed: z.number(), wrote: z.number() }),
});

export type Contact = z.infer<typeof ContactSchema>;
