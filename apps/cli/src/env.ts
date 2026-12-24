const text = (value: string | undefined) => {
  const trimmed = value?.trim();

  return trimmed === "" ? undefined : trimmed;
};

/**
 * This process's whole environment, live and unfiltered. It holds whatever the founder's terminal or
 * launchd did, so nothing hands it to a child as it is: `runEnv`, `unsandboxedEnv` and the dev host's
 * `mainEnv` choose what one gets.
 */
export const inheritedEnv = () => process.env;

/** PATH as it stands, untrimmed: the folders a run's CLIs are found in, and a sandbox keeps. */
export const commandPath = () => process.env.PATH;

export const setCommandPath = (value: string) => {
  process.env.PATH = value;
};

/** SHELL exactly as main was started with it, since a packaged main refuses any but the account's. */
export const startedShell = () => process.env.SHELL;

/** Whether test-mode Stripe charges count, which only an exact `1` opts in to. */
export const countsTestMoney = () => process.env.IDLEBIZ_COUNT_TEST_MONEY === "1";

/**
 * Whether this launch talks to Whop's sandbox, where no money moves. Whop's keys look the same in
 * both, so a developer's launch names it with an exact `1`; an offer made there is never live.
 */
export const inWhopSandbox = () => process.env.IDLEBIZ_WHOP_SANDBOX === "1";

/** The save the update smoke asks `seed-save.seed.ts` to found, or undefined when unset or blank. */
export const seedRoot = () => text(process.env.IDLEBIZ_SEED_ROOT);
