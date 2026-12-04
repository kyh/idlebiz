import { unreachable } from "@repo/domain/errors";
import { useEffect, useEffectEvent, useReducer } from "react";
import { api } from "#/renderer/api.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import type { Submission } from "#/renderer/hooks/use-submission.ts";
import { listen } from "#/renderer/page-events.ts";
import { useAuth } from "#/renderer/state/queries.ts";
import type { AuthFlowEvent } from "@repo/domain/domain";

export type Auth =
  | { phase: "checking" }
  | { phase: "signed-out" }
  | { phase: "logging-in"; lines: readonly string[] }
  | { phase: "login-failed"; lines: readonly string[] }
  | { phase: "signed-in"; lines: readonly string[] };

export type Attempt = Extract<Auth, { lines: readonly string[] }>;

export const linesOf = (a: Auth) => ("lines" in a ? a.lines : []);

const withLine = (attempt: Attempt | null, line: string) => [
  ...(attempt?.lines ?? []).slice(-3),
  line,
];

const probed = (authed: boolean | null) => {
  if (authed === null) {
    return { phase: "checking" } satisfies Auth;
  }

  return (authed ? { lines: [], phase: "signed-in" } : { phase: "signed-out" }) satisfies Auth;
};

type AttemptEvent = { type: "start" } | AuthFlowEvent;

/**
 * A login's progress after one event. A start begins it over, with no lines yet. Done adds no
 * line: another runner may be what signed in while the one the founder is signing in to failed,
 * and its last line says how to finish it.
 */
export const nextAttempt = (attempt: Attempt | null, e: AttemptEvent) => {
  switch (e.type) {
    case "start": {
      return { lines: [], phase: "logging-in" } satisfies Attempt;
    }

    case "url": {
      return {
        lines: withLine(attempt, "Your browser opened — authorize there, then come back."),
        phase: "logging-in",
      } satisfies Attempt;
    }

    case "progress": {
      return { lines: withLine(attempt, e.message), phase: "logging-in" } satisfies Attempt;
    }

    case "done": {
      return { lines: attempt?.lines ?? [], phase: "signed-in" } satisfies Attempt;
    }

    case "error": {
      return {
        lines: withLine(attempt, `Hmm — ${e.message}`),
        phase: "login-failed",
      } satisfies Attempt;
    }

    default: {
      return unreachable(e);
    }
  }
};

/** A login main never started: the ask itself failed, so no event will ever say how it went. */
export const withStart = (auth: Auth, start: Submission) =>
  (start.kind === "failed" && auth.phase === "logging-in" && auth.lines.length === 0
    ? { lines: [`Hmm — ${start.message}`], phase: "login-failed" }
    : auth) satisfies Auth;

/** Main's CLI probe until a login starts here, then that login's progress. */
export const useAuthFlow = (onSignedIn?: () => void) => {
  const { authed } = useAuth();
  const [attempt, dispatch] = useReducer(nextAttempt, null);
  const signedIn = useEffectEvent(() => onSignedIn?.());

  const starting = useSubmission(async () => {
    await api.agents.startLogin();
  });

  useEffect(
    () =>
      listen("auth", (e: AuthFlowEvent) => {
        dispatch(e);

        if (e.type === "done") {
          signedIn();
        }
      }),
    [],
  );

  const login = () => {
    dispatch({ type: "start" });
    starting.submit();
  };

  return { auth: withStart(attempt ?? probed(authed), starting.submission), login };
};
