import { errorMessage } from "@repo/domain/errors";

/** Whether the product's page let a buyer in, or `broken`, `why` in words the team can act on. */
export type UnlockAnswer = { kind: "opens" } | { kind: "broken"; why: string };

const UNLOCK_PARAM = "unlock";

const PAGE_TIMEOUT_MS = 15_000;

const GONE = new Set([401, 404, 405, 410]);

/**
 * Open the page a buyer lands on, as their browser does with no cookie, and follow it to where it
 * ends. A page that turns a checkout away with another 4xx still answers, so only one that is
 * missing, locked or failing is broken, or one that lands home saying, in the `unlock` the checking-who-paid skill's route sends, that its
 * server could not ask Stripe. `paid` says the checkout in `url` is a real paid one, which the page must not refuse.
 */
export const openUnlockPage = async (url: string, paid: boolean): Promise<UnlockAnswer> => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
    await res.body?.cancel();

    if (GONE.has(res.status) || res.status >= 500 || (paid && !res.ok)) {
      return { kind: "broken", why: `it answers ${res.status}` };
    }

    const landed = new URL(res.url).searchParams.get(UNLOCK_PARAM);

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
