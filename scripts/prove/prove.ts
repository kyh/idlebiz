import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import type { Browser } from "playwright";
import { chromiumPath, landingUrl } from "../env.ts";
import { FLOWS } from "./flows.ts";
import type { Flow, FlowName, Surface } from "./flows.ts";

const EVIDENCE_DIR = path.resolve(import.meta.dirname, "../../.evidence");

const VIEWPORT = { height: 900, width: 1280 };

const SURFACES = {
  landing: { start: "pnpm dev:web", url: landingUrl() },
  office: {
    start: 'IDLEBIZ_ROOT_DIR="$(mktemp -d)" pnpm dev:browser',
    url: "http://localhost:31100",
  },
} satisfies Record<Surface, { start: string; url: string }>;

const USAGE = `pnpm prove --list             the feature map: every flow, its surface, route and files
pnpm prove <flow> [flow...]   drive those flows in Chromium
pnpm prove --all              drive every flow

Evidence lands in .evidence/<flow>/: before.png, after.png, a11y.txt, result.json.
Landing flows need \`${SURFACES.landing.start}\` (on PORT, when set).
Office flows need \`${SURFACES.office.start}\`: an empty save, never your own.`;

const isFlowName = (name: string): name is FlowName => Object.hasOwn(FLOWS, name);

const printMap = () => {
  const rows = Object.entries(FLOWS).map(([name, flow]) =>
    [
      `${name}: ${flow.summary}`,
      `  on:    ${flow.surface}`,
      `  route: ${flow.route}`,
      ...flow.files.map((file) => `  file:  ${file}`),
    ].join("\n"),
  );

  process.stdout.write(`${rows.join("\n\n")}\n`);
};

const openChromium = async () => {
  const executablePath = chromiumPath();

  try {
    return await chromium.launch(executablePath === undefined ? {} : { executablePath });
  } catch (error) {
    throw new Error(
      `could not launch Chromium: run \`pnpm exec playwright install chromium\`, or point PROVE_CHROMIUM at a Chromium binary`,
      { cause: error },
    );
  }
};

const prove = async (browser: Browser, name: FlowName) => {
  const flow: Flow = FLOWS[name];
  const { start, url } = SURFACES[flow.surface];
  const dir = path.join(EVIDENCE_DIR, name);
  const consoleErrors: string[] = [];
  const startedAt = performance.now();

  await rm(dir, { force: true, recursive: true });
  await mkdir(dir, { recursive: true });

  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();

  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));

  const drive = async () => {
    try {
      await page.goto(`${url}${flow.route}`);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);

      return { error: `${url} did not open (is \`${start}\` up?): ${why}`, seen: [] };
    }

    await page.screenshot({ caret: "initial", path: path.join(dir, "before.png") });

    try {
      return { error: null, seen: await flow.run(page) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error), seen: [] };
    }
  };

  const outcome = await drive();

  await page.screenshot({ caret: "initial", fullPage: true, path: path.join(dir, "after.png") });
  await writeFile(path.join(dir, "a11y.txt"), await page.locator("body").ariaSnapshot());

  const result = {
    consoleErrors,
    durationMs: Math.round(performance.now() - startedAt),
    error: outcome.error,
    flow: name,
    passed: outcome.error === null,
    seen: outcome.seen,
    surface: flow.surface,
    url: page.url(),
  };

  await writeFile(path.join(dir, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  await context.close();

  return result;
};

const proveEach = async (names: readonly FlowName[]) => {
  const browser = await openChromium();
  let allPassed = true;

  try {
    for (const name of names) {
      const { consoleErrors, durationMs, error, passed } = await prove(browser, name);

      allPassed &&= passed;
      process.stdout.write(
        `${passed ? "✓" : "✗"} ${name} (${durationMs} ms) → .evidence/${name}/\n`,
      );

      if (error !== null) {
        process.stdout.write(`  ${error}\n`);
      }

      if (consoleErrors.length > 0) {
        process.stdout.write(`  console errors: ${consoleErrors.length} (see result.json)\n`);
      }
    }
  } finally {
    await browser.close();
  }

  return allPassed;
};

const main = async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { all: { type: "boolean" }, help: { type: "boolean" }, list: { type: "boolean" } },
  });

  if (values.help === true) {
    process.stdout.write(`${USAGE}\n`);

    return 0;
  }

  if (values.list === true) {
    printMap();

    return 0;
  }

  const names = values.all === true ? Object.keys(FLOWS) : positionals;
  const unknown = names.filter((name) => !isFlowName(name));

  if (names.length === 0 || unknown.length > 0) {
    const problem = unknown.length > 0 ? `unknown flow: ${unknown.join(", ")}\n\n` : "";

    process.stderr.write(`${problem}${USAGE}\n`);

    return 2;
  }

  return (await proveEach(names.filter(isFlowName))) ? 0 : 1;
};

process.exitCode = await main();
