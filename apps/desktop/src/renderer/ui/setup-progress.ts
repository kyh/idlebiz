/** What the company needs connected to run without the founder; Printful is for one kind of business only. */
export interface SetupSteps {
  vercel: boolean;
  stripe: boolean;
  email: boolean;
  neon: boolean;
}

/** How far the setup is, and what the company can do on it. */
export const setupProgress = (steps: SetupSteps) => {
  const done = Object.values(steps).filter(Boolean).length;
  const total = Object.keys(steps).length;

  const verdict = (() => {
    if (done === total) {
      return "fully autonomous";
    }

    if (!steps.vercel) {
      return "it can build, but not ship";
    }

    if (!steps.stripe) {
      return "it can ship, but not sell";
    }

    return "it runs, with gaps";
  })();

  return { done, steps, total, verdict };
};
