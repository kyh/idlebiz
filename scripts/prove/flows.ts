import type { Locator, Page } from "playwright";

/** Where a flow runs: the landing page, or the office page in a browser. */
export type Surface = "landing" | "office";

/** One feature an agent can reach, and the words on screen that prove it worked. */
export interface Flow {
  readonly summary: string;
  readonly surface: Surface;
  readonly route: string;
  readonly files: readonly string[];
  /** Drives a page already open on `route`, and answers what it saw. */
  readonly run: (page: Page) => Promise<readonly string[]>;
}

const SEEN_WITHIN_MS = 30_000;

const see = async (page: Page, words: string) => {
  await page.getByText(words).first().waitFor({ timeout: SEEN_WITHIN_MS });

  return words;
};

const seeHeading = async (page: Page, name: string) => {
  await page.getByRole("heading", { exact: true, name }).waitFor({ timeout: SEEN_WITHIN_MS });

  return name;
};

const wordsOf = async (locator: Locator) => {
  await locator.waitFor({ timeout: SEEN_WITHIN_MS });

  const words = await locator.textContent();

  return words?.trim() ?? "";
};

const LANDING = "apps/web/src/app";
const ONBOARDING = "apps/desktop/src/renderer/ui";

const openIntro = async (page: Page) => {
  await page.getByRole("button", { name: "Start your company" }).click({ timeout: SEEN_WITHIN_MS });

  return await see(page, "Hey! Welcome to the world of IDLEBIZ!");
};

const skipToTheIntrosEnd = async (page: Page) => {
  await page.getByRole("button", { name: "skip" }).click();

  return await see(page, "Real usage, too.");
};

/** Every flow `pnpm prove` can drive, by name. `pnpm prove --list` prints this map. */
export const FLOWS = {
  "founding-cli-check": {
    files: [`${ONBOARDING}/auth-step.tsx`, "apps/desktop/src/renderer/hooks/use-auth-flow.ts"],
    route: "/",
    run: async (page) => {
      const met = await openIntro(page);

      await skipToTheIntrosEnd(page);
      await page.getByText("Checking your CLI…").waitFor({
        state: "hidden",
        timeout: SEEN_WITHIN_MS,
      });
      await page.getByRole("button", { name: "Real usage, too." }).click();
      const needsCli = page.getByText("I don't see a coding CLI signed in on this machine.");
      const hasCli = page.getByText("So. Tell me about the founder. What's your name?");
      const answered = await wordsOf(needsCli.or(hasCli));

      return (await needsCli.isVisible())
        ? [met, answered, await wordsOf(page.getByRole("button", { name: "Set up workforce" }))]
        : [met, answered];
    },
    summary:
      "Founding asks for a CLI when none is signed in, and for your name when one is (never signs in)",
    surface: "office",
  },
  "founding-intro": {
    files: [`${ONBOARDING}/onboarding.tsx`, `${ONBOARDING}/onboarding-script.ts`],
    route: "/",
    run: async (page) => [await openIntro(page), await skipToTheIntrosEnd(page)],
    summary: "Start a company from the title screen and hear the first investor out",
    surface: "office",
  },
  "landing-download": {
    files: [`${LANDING}/page.tsx`, `${LANDING}/cta.tsx`],
    route: "/",
    run: async (page) => {
      const title = await seeHeading(page, "IdleBiz");
      const download = page.getByRole("link", { name: "Download for Mac" });
      const target = await download.getAttribute("href");

      if (target === null || !target.startsWith("https://github.com/kyh/idlebiz/releases")) {
        throw new Error(`the download leads to ${String(target)}, not this repo's releases`);
      }

      return [title, await wordsOf(download), target];
    },
    summary: "Read the pitch and find the download, which leads to the repo's releases",
    surface: "landing",
  },
  "landing-employee": {
    files: [`${LANDING}/office-life.tsx`, `${LANDING}/window-card.tsx`],
    route: "/",
    run: async (page) => {
      const employee = page.locator(".px-npc");

      await employee.waitFor({ timeout: SEEN_WITHIN_MS });
      await page.getByText("An idle game business simulator").first().click();
      await page.locator(".px-selector").waitFor({ timeout: SEEN_WITHIN_MS });
      await page.locator(".px-selector").waitFor({ state: "detached", timeout: SEEN_WITHIN_MS });

      return [`walked to the click and said: ${await wordsOf(employee.locator(".px-say"))}`];
    },
    summary: "Click the office and the employee walks there and says something corporate",
    surface: "landing",
  },
  "landing-not-found": {
    files: [`${LANDING}/not-found.tsx`, `${LANDING}/status-page.tsx`],
    route: "/no-such-page",
    run: async (page) => {
      const missing = await seeHeading(page, "Page not found");

      await page.getByRole("link", { name: "Back home" }).click();

      return [missing, await see(page, "Download for Mac")];
    },
    summary: "Land on a page that is not there and get back home",
    surface: "landing",
  },
  "landing-pages": {
    files: [`${LANDING}/prose-page.tsx`, "apps/web/src/lib/agent/site-content.ts"],
    route: "/about",
    run: async (page) => {
      const seen = [await seeHeading(page, "About IdleBiz")];

      for (const name of ["Privacy Policy", "Contact"]) {
        await page.locator("footer").getByRole("link", { name }).click();
        seen.push(await seeHeading(page, name));
      }

      return seen;
    },
    summary: "Walk the trust pages by the footer that links them",
    surface: "landing",
  },
} satisfies Record<string, Flow>;

export type FlowName = keyof typeof FLOWS;
