import { errorMessage } from "@repo/domain/errors";

/** Whether the product's page let a buyer in, or `broken`, `why` in words the team can act on. */
export type UnlockAnswer = { kind: "opens" } | { kind: "broken"; why: string };

const UNLOCK_PARAM = "unlock";

const PAGE_TIMEOUT_MS = 15_000;

const MAX_HOPS = 10;

const GONE = new Set([401, 404, 405, 410]);

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

const bareHost = ({ host }: URL) => host.replace(/^www\./u, "");

const staysOn = (page: URL, next: URL) =>
  next.protocol === "https:" && bareHost(next) === bareHost(page);

type Landing = { kind: "answered"; at: URL; status: number } | { kind: "left"; at: URL };

const follow = async (page: URL): Promise<Landing> => {
  const signal = AbortSignal.timeout(PAGE_TIMEOUT_MS);
  let at = page;

  for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
    const res = await fetch(at, { redirect: "manual", signal });
    await res.body?.cancel();
    const location = res.headers.get("location");

    if (!REDIRECTS.has(res.status) || location === null) {
      return { at, kind: "answered", status: res.status };
    }

    at = new URL(location, at);

    if (!staysOn(page, at)) {
      return { at, kind: "left" };
    }
  }

  throw new Error(`it redirects more than ${MAX_HOPS} times`);
};

const shut = (status: number, paid: boolean) =>
  GONE.has(status) || status >= 500 || (paid && (status < 200 || status > 299));

/**
 * Open the page a buyer lands on, as their browser does with no cookie, and follow it to where it
 * ends. A page that turns a checkout away with another 4xx still answers, so only one that is
 * missing, locked or failing is broken, or one that lands home saying, in the `unlock` the checking-who-paid skill's route sends, that its
 * server could not ask Stripe. It is followed only over https on its own host: the team wrote the page,
 * and main, outside their sandbox, must not be sent on to a service on this Mac or its network. One
 * that sends the buyer elsewhere has answered. `paid` says the checkout in `url` is a real paid one, which the page must not refuse.
 */
export const openUnlockPage = async (url: string, paid: boolean): Promise<UnlockAnswer> => {
  try {
    const landing = await follow(new URL(url));

    if (landing.kind === "answered" && shut(landing.status, paid)) {
      return { kind: "broken", why: `it answers ${landing.status}` };
    }

    const landed = landing.at.searchParams.get(UNLOCK_PARAM);

    if (landed === "retry") {
      return {
        kind: "broken",
        why: "its server could not ask Stripe about the checkout, which a missing or wrong key of the product's own causes",
      };
    }

    return paid && landed === "refused"
      ? {
          kind: "broken",
          why: "it refuses a checkout that is paid, which code still naming another payment link causes",
        }
      : { kind: "opens" };
  } catch (error) {
    return { kind: "broken", why: `it did not load: ${errorMessage(error)}` };
  }
};
