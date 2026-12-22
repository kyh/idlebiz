---
name: practices-development
description: How this repo expects work to be done and proved (which tooling lives with the developer, which lives in the repo, and what counts as proof a change works). Use before verifying a change end to end, writing a PR's evidence, or adding agent tooling to the repo.
---

# Development practices

How this repo does it, and where each choice is documented. This file is a pointer: install steps, flags and usage live at the linked source, which stays current. Read them there; don't copy them here.

- **Read the linked page before you build.** The link is the source of truth, not the row. If upstream has moved on, follow upstream and update the row.
- **Change the row with the code.** Adopting, dropping or changing a convention changes its row in the same commit.
- **No row without a link.** Where upstream is silent, the row points at the file the choice rests on.

## The repo's tooling and the developer's

| Practice                                                                                                                                                                                                                                                                                                                            | Where                                              | Upstream                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------- |
| The repo commits only what every contributor needs: the `practices-*` skills, its own scripts and agent settings. Workflow skills are each developer's choice: install them at user level, never into `.agents/skills/`. The skills under `apps/cli/resources/skills` are the game's, for its employees, not for work on this repo. | `.agents/skills/`, `.claude/skills/` (links to it) | [skills CLI](https://github.com/vercel-labs/skills)           |
| Recommended: Matt Pocock's engineering skills, for planning, TDD, debugging and review. Install per its README, at user level.                                                                                                                                                                                                      | user level                                         | [mattpocock/skills](https://github.com/mattpocock/skills)     |
| The agent-browser CLI is installed at user level and explores the running page by hand. Employees' runs use it too, so `pnpm check:mac` fails without it. Exploring finds a problem; a `pnpm e2e` flow tests the fix.                                                                                                               | user level, `AGENTS.md` (Verify)                   | [agent-browser](https://github.com/vercel-labs/agent-browser) |

## What counts as proof

There are three kinds of test, the same in every kyh repo:

- **Unit** (`pnpm test`, part of `pnpm verify`): plain `node --test` on the code itself, with no app running. CI runs it.
- **Smoke** (`pnpm smoke`): a plain Node script that calls the running app over HTTP, with no browser. CI runs it. The packaged Mac app has smokes of its own, run by hand with `pnpm check:mac`.
- **End-to-end** (`pnpm e2e`): Playwright drives the running app in a browser and saves screenshots. It is run by hand, never in CI.

Each answers a different question; a PR passes the ones its change reaches.

| Practice                                                                                                                                                                                                                           | Where                                                                       | Upstream                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `pnpm verify` passes before every push: the static gate, whose steps CI runs on Linux.                                                                                                                                             | `package.json` `verify`, `.github/workflows/ci.yml`                         | [Turborepo: running tasks](https://turborepo.dev/docs/crafting-your-repository/running-tasks) |
| `pnpm smoke` passes on the built server, booted on an empty save: the runtime CI gate, over HTTP with no browser.                                                                                                                  | `apps/cli/scripts/smoke.ts`, `.github/workflows/ci.yml`                     | [Node.js: fetch](https://nodejs.org/api/globals.html#fetch)                                   |
| `pnpm check:mac` passes on the owner's Mac for a change to the sandbox, a gate, the shell or the pack, and before a release: the gate suites and the packaged smokes. Elsewhere those suites skip, so the PR says they went unrun. | `package.json` `check:mac`, `docs/packaging.md`                             | [Node.js test runner](https://nodejs.org/api/test.html)                                       |
| A change to the landing page or the first founding screens is tested end to end with `pnpm e2e <flow>`, and the PR cites `.evidence/<flow>/`. No flow covers it: add one. It runs locally, not in CI or `verify`.                  | `scripts/e2e/`                                                              | [Playwright Library](https://playwright.dev/docs/library)                                     |
| A flow never starts a run or a sign-in: the office is served on an empty temporary save, and past the sign-in screen founding is a real run. The office itself is driven by hand, on a Mac, on the stand-in model.                 | `scripts/e2e/flows.ts`, `AGENTS.md` (Verify)                                | [agent-browser](https://github.com/vercel-labs/agent-browser)                                 |
| No harness opens the Electron window, whose fuses turn inspection off. Its logic has node suites, the packaged app its smokes, and the window is looked at by eye.                                                                 | `apps/desktop/scripts/package.ts`, `apps/desktop/scripts/smoke-packaged.ts` | [Electron fuses](https://www.electronjs.org/docs/latest/tutorial/fuses)                       |
