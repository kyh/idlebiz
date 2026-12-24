import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { startDevHost } from "../src/dev-host/host.ts";
import { inheritedEnv } from "../src/env.ts";

const SERVER = path.resolve(import.meta.dirname, "../dist/index.js");
const REQUEST_TIMEOUT_MS = 15_000;

const passed = (line: string) => {
  process.stdout.write(`✓ ${line}\n`);
};

const get = async (url: string, cookie?: string) =>
  await fetch(url, {
    headers: cookie === undefined ? {} : { cookie },
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

const checkPage = async (handoffUrl: string) => {
  const { origin } = new URL(handoffUrl);
  const stranger = await get(`${origin}/`);

  assert.equal(stranger.status, 401, "the page answered a visitor with no session");
  passed("the page turns away a visitor with no session");

  const handoff = await get(handoffUrl);
  const cookie = handoff.headers.getSetCookie()[0]?.split(";")[0];

  assert.equal(handoff.status, 303, "the handoff link did not redirect");
  assert.ok(cookie !== undefined, "the handoff link set no session cookie");

  const page = await get(`${origin}/`, cookie);
  const html = await page.text();

  assert.equal(page.status, 200, "the page refused its own session");
  assert.match(html, /<title>IdleBiz<\/title>/u);

  const script = /src="(?<src>\/assets\/[^"]+\.js)"/u.exec(html)?.groups?.src;

  assert.ok(script !== undefined, "the page names no script");

  const served = await get(`${origin}${script}`, cookie);

  assert.equal(served.status, 200, `the page's ${script} is missing`);
  assert.match(served.headers.get("content-type") ?? "", /^text\/javascript/u);
  passed("a handoff link signs in once and the page loads its script");

  const again = await get(handoffUrl);

  assert.deepEqual(again.headers.getSetCookie(), [], "a spent handoff link signed in again");
  passed("a spent handoff link signs nobody in");
};

const checkFounderCommand = async (root: string) => {
  const { stdout } = await promisify(execFile)(process.execPath, [SERVER, "status"], {
    env: { ...inheritedEnv(), IDLEBIZ_ROOT_DIR: root },
    timeout: REQUEST_TIMEOUT_MS,
  });

  passed(`\`idlebiz status\` reaches the server: ${stdout.trim().split("\n")[0]}`);
};

if (!existsSync(SERVER)) {
  throw new Error("the server is not built: run `pnpm build` first");
}

const root = await mkdtemp(path.join(tmpdir(), "idlebiz-smoke-"));
const lines: string[] = [];

try {
  const host = await startDevHost({ log: (line) => lines.push(line), root });

  try {
    passed("the built server boots on an empty save");
    await checkPage(await host.handoff());
    await checkFounderCommand(root);
  } finally {
    await host.stop();
  }

  assert.ok(lines.includes("[host] main exited (code 0)"), "the server did not stop cleanly");
  passed("the server stops cleanly");
} catch (error) {
  process.stderr.write(`${lines.join("\n")}\n`);
  throw error;
} finally {
  await rm(root, { force: true, recursive: true });
}
