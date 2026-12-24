import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach } from "node:test";
import type { RunnerId } from "@repo/domain/runners";
import { openSave } from "../paths.ts";
import * as store from "../store/store.ts";
import type { FoundingHire } from "../store/store.ts";
import { standInForStripeCli } from "../stripe-projects/cli.ts";

const REFUSES_EVERY_CALL = "process.exitCode = 1";

/**
 * Opens a save root of the calling test file's own for each of its tests, deleted after its last.
 * The folder is made before the first test, not when the file is collected: a file whose every
 * test skips runs no afterAll, and would leave one behind. Stripe's CLI refuses every call, so no
 * test reaches Stripe through it: one that connects an account stands `fakeStripeCli` in.
 */
export const tempSave = () => {
  const root = path.join(tmpdir(), `idlebiz-test-${randomUUID()}`);
  openSave(root);
  standInForStripeCli([process.execPath, "-e", REFUSES_EVERY_CALL]);
  before(() => {
    mkdirSync(root);
  });
  after(() => {
    rmSync(root, { force: true, recursive: true });
  });

  return root;
};

/** `tempSave`, emptied and booted before each test, so each starts on a save with no company. */
export const freshSave = () => {
  const root = tempSave();
  beforeEach(() => {
    rmSync(root, { force: true, recursive: true });
    store.initStore();
  });

  return root;
};

/** A hire as founding takes one: an engineer who ships, on claude unless `runner` says otherwise. */
export const hire = (name: string, title = "Engineer", runner: RunnerId = "claude") =>
  ({ name, persona: "ships", role: "engineer", runner, spriteSeed: name, title }) as const;

type Founding = Parameters<typeof store.foundCompany>[0];

/**
 * Kai founds Acme on the open save with `team`: a software company out to ship, spending without
 * a cap, unless `over` says otherwise.
 */
export const foundAcme = (
  team: readonly FoundingHire[] = [],
  over: Partial<Omit<Founding, "hires">> = {},
) =>
  store.foundCompany({
    background: null,
    budget: { mode: "infinite" },
    businessType: "software",
    founderName: "Kai",
    founderSpriteSeed: "seed",
    mission: "ship",
    name: "Acme",
    ...over,
    hires: team,
  });
