import { z } from "zod";

/** The accounts the founder connects through one Stripe sign-in rather than by pasting a key. */
export const CONNECTED_SERVICES = ["vercel", "stripe", "email", "neon"] as const;

export type ConnectedService = (typeof CONNECTED_SERVICES)[number];

const service = z.enum(CONNECTED_SERVICES);

/** Who a page the founder has to approve on belongs to. */
export const APPROVERS = ["stripe", "vercel", "neon", "resend"] as const;

/**
 * How connecting an account goes, one at a time. `approval` waits on the founder at `url`: Stripe's
 * sign-in shows `code`, which its page must show too.
 */
export const ConnectingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("idle") }),
  z.object({ kind: z.literal("preparing"), service }),
  z.object({ kind: z.literal("finishing"), service }),
  z.object({
    at: z.enum(APPROVERS),
    code: z.string().nullable(),
    kind: z.literal("approval"),
    service,
    url: z.url({ protocol: /^https$/u }),
  }),
  z.object({ kind: z.literal("failed"), reason: z.string(), service }),
]);

export type Connecting = z.infer<typeof ConnectingSchema>;

/** Which accounts are connected, and how the one being connected goes. */
export const ConnectionsSchema = z.object({
  connected: z.array(service),
  connecting: ConnectingSchema,
});

export type Connections = z.infer<typeof ConnectionsSchema>;
