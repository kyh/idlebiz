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

| Practice                                                                                                                                                                                                                                                                                 | Where                                                                            | Upstream                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| The repo commits only what every contributor needs: the `practices-*` skills, its own scripts and agent settings. Workflow skills are each developer's choice: install them at user level, never into `.agents/skills/`. The skills a run loads are product code, kept apart from these. | `.agents/skills/`, `.claude/skills/` (links to it), `apps/cli/resources/skills/` | [skills CLI](https://github.com/vercel-labs/skills)           |
| Recommended: Matt Pocock's engineering skills, for planning, TDD, debugging and review. Install per its README, at user level.                                                                                                                                                           | user level                                                                       | [mattpocock/skills](https://github.com/mattpocock/skills)     |
| agent-browser is required, not a preference: runs drive it, `pnpm check:mac` fails without it, and it is how the office page is looked at. Install and drive it per its own docs.                                                                                                        | `package.json` `check:mac`, `AGENTS.md` (Verify a change end-to-end)             | [agent-browser](https://github.com/vercel-labs/agent-browser) |

## What counts as proof

Each check answers a different question; a PR passes the ones its change reaches. What each one runs is in its script, not here.

| Practice                                                                                                                                                                                                          | Where                                               | Upstream                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `pnpm verify` passes before every commit: the static CI gate.                                                                                                                                                     | `package.json` `verify`, `.github/workflows/ci.yml` | [Turborepo: running tasks](https://turborepo.dev/docs/crafting-your-repository/running-tasks)    |
| `pnpm check:mac` passes on a branch touching the sandbox, a gate, the shell or the pack, on the owner's Mac. Work done anywhere else says in the PR that it went unrun.                                           | `package.json` `check:mac`, `docs/packaging.md`     | [Electron: automated testing](https://www.electronjs.org/docs/latest/tutorial/automated-testing) |
| A change the player can see is driven live in the office page on an empty save root, and the PR says what was seen. Nothing drives the Electron window: it is looked at by eye, or the PR says it went unchecked. | `AGENTS.md` (Verify a change end-to-end)            | [agent-browser](https://github.com/vercel-labs/agent-browser)                                    |
