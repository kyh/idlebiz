import type { ConnectedService, Connecting, Connections } from "@repo/domain/connections";
import { unreachable } from "@repo/domain/errors";

const NAMES = {
  email: "Resend",
  neon: "Neon",
  stripe: "Stripe",
  vercel: "Vercel",
} satisfies Record<ConnectedService, string>;

const APPROVERS = {
  neon: "Neon",
  resend: "Resend",
  stripe: "Stripe",
  vercel: "Vercel",
} satisfies Record<Extract<Connecting, { kind: "approval" }>["at"], string>;

/** What an account's step in Setup shows of connecting it. */
export type ConnectionView =
  | { kind: "ready"; button: string; held: string | null; failure: string | null }
  | { kind: "connected" }
  | { kind: "going"; doing: string; page: { url: string; code: string | null } | null };

type Going = Exclude<Connecting, { kind: "idle" | "failed" }>;

const doingOf = (connecting: Going) => {
  switch (connecting.kind) {
    case "preparing": {
      return `Getting ready to connect ${NAMES[connecting.service]}. The first time takes about a minute, then a page opens in your browser for you to approve.`;
    }

    case "approval": {
      return `Approve IdleBiz on the ${APPROVERS[connecting.at]} page in your browser.`;
    }

    case "finishing": {
      return `Finishing with ${NAMES[connecting.service]}…`;
    }

    default: {
      return unreachable(connecting);
    }
  }
};

/** `service`'s part in `connections`: what connecting it waits on, or the button that starts it, held while another account goes first. */
export const connectionView = (
  { connected, connecting }: Connections,
  service: ConnectedService,
): ConnectionView => {
  const button = connected.includes(service) ? "Reconnect" : `Connect ${NAMES[service]}`;

  if (connecting.kind === "idle") {
    return { button, failure: null, held: null, kind: "ready" };
  }

  if (connecting.kind === "failed") {
    return connecting.service === service
      ? { button: "Try again", failure: connecting.reason, held: null, kind: "ready" }
      : { button, failure: null, held: null, kind: "ready" };
  }

  if (connecting.service !== service) {
    if (connected.includes(service)) {
      return { kind: "connected" };
    }

    const held = `Finish connecting ${NAMES[connecting.service]} first.`;

    return { button, failure: null, held, kind: "ready" };
  }

  return {
    doing: doingOf(connecting),
    kind: "going",
    page: connecting.kind === "approval" ? { code: connecting.code, url: connecting.url } : null,
  };
};

/** What the founder has to do now to go on with connecting an account, or null while nothing waits on them. */
export const waitingOnFounder = ({ connecting }: Connections): string | null =>
  connecting.kind === "approval"
    ? `waiting for you to approve ${APPROVERS[connecting.at]} in your browser`
    : null;
