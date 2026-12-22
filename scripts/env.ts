const text = (value: string | undefined) => {
  const trimmed = value?.trim();

  return trimmed === "" ? undefined : trimmed;
};

/** The landing page `pnpm e2e` drives: `pnpm dev:web`'s, on the PORT it takes too. */
export const landingUrl = () => `http://localhost:${text(process.env.PORT) ?? "3000"}`;

/** A Chromium for `pnpm e2e` other than the one Playwright installed, or undefined when blank. */
export const chromiumPath = () => text(process.env.E2E_CHROMIUM);
