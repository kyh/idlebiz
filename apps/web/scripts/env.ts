const text = (value: string | undefined) => {
  const trimmed = value?.trim();

  return trimmed === "" ? undefined : trimmed;
};

/** A Chromium for the clip other than the one Playwright installed, or undefined when unset or blank. */
export const chromiumPath = () => text(process.env.PLAYWRIGHT_CHROMIUM);
