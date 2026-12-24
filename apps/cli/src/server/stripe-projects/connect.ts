import { setTimeout as sleep } from "node:timers/promises";
import type {
  APPROVERS,
  Connecting,
  Connections,
  ConnectedService,
} from "@repo/domain/connections";
import { CONNECTED_SERVICES } from "@repo/domain/connections";
import { errorMessage, unreachable } from "@repo/domain/errors";
import { z } from "zod";
import { guarded, report } from "../lib/report.ts";
import type { KeyKept } from "../lib/vendor-call.ts";
import { keepResendKey } from "../mail/email.ts";
import { RefusalError } from "../refusal.ts";
import { keepStripeKey } from "../stripe/key.ts";
import { RESEND_API_KEY, STRIPE_SECRET_KEY } from "../vault/names.ts";
import { getSecret } from "../vault/vault.ts";
import { installProjectsPlugin, stripeProjects } from "./cli.ts";
import type { CliAnswer, CliRefusal } from "./cli.ts";
import { connectedAt, noteConnected } from "./connected.ts";
import { isLinked, keyEnding, keysNamed, provision } from "./resources.ts";
import type { Provisioned, Service } from "./resources.ts";

const PROJECT = "idlebiz";
const APPROVAL_MS = 10 * 60_000;
const ASK_AGAIN_MS = 3000;

type Approver = (typeof APPROVERS)[number];

const isConnected = (service: ConnectedService) => {
  switch (service) {
    case "vercel":
    case "neon": {
      return connectedAt(service) !== null;
    }

    case "stripe": {
      return getSecret(STRIPE_SECRET_KEY) !== null;
    }

    case "email": {
      return getSecret(RESEND_API_KEY) !== null;
    }

    default: {
      return unreachable(service);
    }
  }
};

const ApprovalSchema = z.union([
  z
    .object({ browser_url: z.string(), verification_code: z.string() })
    .transform((it) => ({ code: it.verification_code, url: it.browser_url })),
  z.object({ redirect_url: z.string() }).transform((it) => ({ code: null, url: it.redirect_url })),
]);

const saidBy = ({ error }: CliRefusal) => error.message || error.code;

const needsApproval = (answer: CliAnswer): answer is CliRefusal =>
  !answer.ok && answer.error.code === "BROWSER_AUTH_REQUIRED";

const keyIn = (made: Provisioned, suffix: string) => {
  if (made.kind === "signed-out") {
    throw new RefusalError("Stripe signed IdleBiz out while it was connecting. Connect again.");
  }

  if (made.kind === "failed") {
    throw new RefusalError(made.reason);
  }

  const key = keyEnding(made.keys, suffix);

  if (key === null) {
    throw new RefusalError("Stripe handed over no key. Connect again.");
  }

  return key;
};

const keepKey = async (
  made: { service: Service; name: string; suffix: string },
  keep: (key: string, signal: AbortSignal) => Promise<KeyKept>,
  signal: AbortSignal,
) => {
  let kept = await keep(keyIn(await provision(made.service, made.name), made.suffix), signal);

  if (kept.kind === "refused") {
    signal.throwIfAborted();
    kept = await keep(keyIn(await keysNamed(made.name, true), made.suffix), signal);
  }

  if (kept.kind !== "kept") {
    throw new RefusalError(kept.reason);
  }
};

const finish = async (service: ConnectedService, signal: AbortSignal) => {
  signal.throwIfAborted();

  switch (service) {
    case "vercel":
    case "neon": {
      noteConnected(service);

      return;
    }

    case "email": {
      await keepKey(
        { name: "mail", service: "resend/email", suffix: "_API_KEY" },
        keepResendKey,
        signal,
      );

      return;
    }

    case "stripe": {
      await keepKey(
        { name: "charging", service: "stripe/livemode", suffix: "_SECRET_KEY" },
        keepStripeKey,
        signal,
      );

      return;
    }

    default: {
      unreachable(service);
    }
  }
};

/** What a connection tells the rest of main, and what it opens in the founder's browser. */
interface ConnectionsDeps {
  /** Hears each move of it. */
  changed: (connections: Connections) => void;
  /** Hears an account newly connected. */
  connected: (service: ConnectedService) => void;
  open: (url: string) => Promise<void>;
  /** How long after an unapproved answer Stripe is asked again. */
  askAgainMs?: number;
}

/**
 * The founder's accounts, connected one at a time through Stripe's CLI. `connect` starts one, and
 * `status` and what is heard say how it goes; `cancel` stops waiting on the founder, and what they
 * already approved stays approved. `ended` is when the one going has stopped, cancelled or not:
 * nothing it does saves a key after that.
 */
export const createConnections = ({
  askAgainMs = ASK_AGAIN_MS,
  changed,
  connected: heardConnected,
  open,
}: ConnectionsDeps) => {
  let connecting: Connecting = { kind: "idle" };
  let going: AbortController | null = null;
  let job: Promise<void> = Promise.resolve();

  const status = (): Connections => ({
    connected: CONNECTED_SERVICES.filter(isConnected),
    connecting,
  });

  const move = (next: Connecting) => {
    connecting = next;
    guarded("connections status", () => {
      changed(status());
    });
  };

  const askFounder = async (service: ConnectedService, at: Approver, refusal: CliRefusal) => {
    const asked = ApprovalSchema.safeParse(refusal.error.details);

    if (!asked.success) {
      throw new RefusalError(saidBy(refusal));
    }

    const { code, url } = asked.data;

    if (connecting.kind === "approval" && connecting.url === url) {
      return;
    }

    if (!URL.canParse(url) || new URL(url).protocol !== "https:") {
      throw new RefusalError(`Stripe sent an address IdleBiz does not open: ${url}`);
    }

    move({ at, code, kind: "approval", service, url });

    try {
      await open(url);
    } catch (error) {
      report("open the approval page", error);
    }
  };

  const approvedBy = async (signal: AbortSignal, answered: () => Promise<boolean>) => {
    const until = Date.now() + APPROVAL_MS;

    while (!(await answered())) {
      if (Date.now() > until) {
        throw new RefusalError("nobody approved it within 10 minutes");
      }

      await sleep(askAgainMs, undefined, { signal });
    }
  };

  const signIn = (service: ConnectedService, signal: AbortSignal) =>
    approvedBy(signal, async () => {
      const answer = await stripeProjects(["init", PROJECT, "--yes", "--skip-skills"], signal);

      if (needsApproval(answer)) {
        await askFounder(service, "stripe", answer);
      } else if (!answer.ok) {
        throw new RefusalError(saidBy(answer));
      }

      return answer.ok;
    });

  const link = async (
    service: ConnectedService,
    provider: Exclude<Approver, "stripe">,
    signal: AbortSignal,
  ) => {
    const ask = () => stripeProjects(["link", provider, "--accept-tos", "--yes"], signal);
    const first = await ask();

    if (first.ok) {
      return;
    }

    if (!needsApproval(first)) {
      throw new RefusalError(saidBy(first));
    }

    await askFounder(service, provider, first);
    await approvedBy(signal, () => isLinked(provider, signal));
    const adopted = await ask();

    if (!adopted.ok) {
      throw new RefusalError(saidBy(adopted));
    }
  };

  const run = async (service: ConnectedService, signal: AbortSignal) => {
    await installProjectsPlugin(signal);
    await signIn(service, signal);

    if (service !== "stripe") {
      move({ kind: "finishing", service });
      await link(service, service === "email" ? "resend" : service, signal);
    }

    move({ kind: "finishing", service });
    await finish(service, signal);
  };

  const connect = (service: ConnectedService) => {
    if (going !== null) {
      throw new RefusalError("Another account is being connected: finish or cancel it first.");
    }

    const mine = new AbortController();
    going = mine;
    move({ kind: "preparing", service });

    job = (async () => {
      let next: Connecting = { kind: "idle" };
      let connected = false;

      try {
        await run(service, mine.signal);
        connected = true;
      } catch (error) {
        if (!mine.signal.aborted) {
          if (!(error instanceof RefusalError)) {
            report(`connect ${service}`, error);
          }

          next = { kind: "failed", reason: errorMessage(error), service };
        }
      }

      going = null;
      move(next);

      if (connected && !mine.signal.aborted) {
        guarded(`connected ${service}`, () => {
          heardConnected(service);
        });
      }
    })();
  };

  const cancel = () => {
    if (going === null) {
      move({ kind: "idle" });
    }

    going?.abort();
  };

  const ended = () => job;

  return { cancel, connect, ended, status };
};

export type ConnectionsJob = ReturnType<typeof createConnections>;
