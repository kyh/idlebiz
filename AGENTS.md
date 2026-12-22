# AGENTS.md

**IdleBiz** is a retro RPG-style idle business sim where the employees are the player's own
coding CLIs. `apps/desktop` is an Electron shell around the office page; `apps/cli` is the
`idlebiz` binary, whose `idlebiz serve` is main: it spawns real `claude` / `codex` sessions and
saves the company as markdown under `~/.idlebiz/`. Every other `idlebiz` verb is a company tool
runs call. `apps/web` is the landing page; the app sends it nothing.

This guide is the workflow, the map and the traps. Each mechanic is told once under `docs/`
([How it works](#how-it-works)); the decisions behind them are `CLAUDE.md`'s, read it first.

Paths are short: `server/…` and `commands/…` are under `apps/cli/src/`, `renderer/…` and
`shell/…` under `apps/desktop/src/`, `@repo/<pkg>/<module>` is `packages/<pkg>/src/<module>.ts`.

> The `AGENTS.md` files under `~/.idlebiz/company/agents/<slug>/` are game data (an employee's
> instructions), and a product workspace's `AGENTS.md` is its team's notes. Unrelated to this one.

## How we work

The same text in every kyh repo: change it in `kyh/init` first, then copy it out. A stricter rule
elsewhere in this repo wins.

- **Test what you changed, once, as you go.** Run the full `pnpm verify` once, before you push, not
  before each commit. Re-run a passing check only when a later change could affect it. Don't
  benchmark or compare old and new unless asked.
- **Go deeper where a mistake is costly**: a schema change or migration, auth, payments, a release,
  or a bug that is hard to reproduce. Check those as much as they need.
- **Do what was asked.** List other problems you notice at the end, and leave them alone.
- **When a request is unclear, pick a sensible default, say which, and keep going.** Ask first only
  when a wrong guess would be hard to undo.
- **Visual work gets a fresh reviewer.** Before you call it done, have a subagent that hasn't seen
  the work critique screenshots of it. Fix what it finds, in two rounds at most.

## Quickstart

```sh
pnpm install
pnpm verify        # typecheck · lint · knip · format · test · build
pnpm dev:web       # landing page → http://localhost:3000
pnpm dev:browser   # the office in a browser → http://localhost:31100/
pnpm dev:desktop   # the app's own window (Electron)
```

Nothing to provision or seed past `pnpm install`. `dev:desktop` and `dev:browser` first run
`pnpm dev:kill` (`apps/desktop/scripts/devkill.sh`), which stops this checkout's desktop session
(supervisor, shell, dev server, main) and kills what remains after ten seconds; `dev:web`, `verify`
and tests survive it. Startup fails while another process holds port **31100**. Both watch-build
main (`apps/cli/dist`) and restart it on change; the page hot-reloads on main's origin, and a shell
change relaunches the shell.

## The one hard prerequisite

The app is inert without a **signed-in `claude` or `codex` CLI on PATH**
(`packages/agent-driver/src/detect.ts`; the UI gate is `renderer/ui/auth-gate.tsx`). IdleBiz keeps
no model credentials: runs bill the player's CLI login. Preflight before deciding what you can
verify:

```sh
claude --version; codex --version   # at least one
agent-browser --version             # missing ⇒ npm i -g agent-browser && agent-browser install
```

Runs need macOS: elsewhere main boots but starts no run. Without a CLI you still get the static
gate and the CLI-free surfaces below.

## Verify a change end-to-end

`pnpm verify` is the static gate. `.github/workflows/ci.yml` runs the same six steps on Linux for
every push to main and every PR: keep the lists in step, and pin each action by commit SHA.
Vercel's build of `apps/web` is a second check.

`pnpm check:mac` runs what only a Mac can, on the owner's Mac: on a branch touching the sandbox, a
gate, the shell or the pack, and on main before `release:publish`. It fails if `claude`, `codex`
or `agent-browser` is missing, then runs `pnpm test` with every gate suite, `pnpm smoke:desktop`
and `pnpm smoke:update` ([Packaging and release](docs/packaging.md)). What the sandbox refused:

```sh
log show --last 60m --style compact --predicate 'sender == "Sandbox"' | grep -E 'deny\('
```

**Compiler.** `tsconfig.base.json` extends `@kyh/tsconfig/base.json` and adds
`exactOptionalPropertyTypes`, `noImplicitReturns`, `noImplicitOverride`, `erasableSyntaxOnly` and
unused checks; workspaces add only `lib`, `types`, `include`, `jsx`. Page code extends
`tsconfig.page.json` (ES2023). `pnpm typecheck` runs `next typegen` first; on a fresh clone run it
before `pnpm lint`, whose type-aware rules read those types.

**Lint** (`oxlint.config.ts`) is type-aware and fails on any warning or unused disable. Every
relative and `#/` import names its `.ts`/`.tsx`, since node strips types and resolves nothing, and
node never runs JSX. CLAUDE.md's Code section has the rules set otherwise and what to write
instead of a prose comment, an annotated return or a test double. A disable, when a rule is truly
wrong for a line: `// oxlint-disable-next-line rule -- why`.

**Follow the upstream guide.** The `practices-*` skills (development, tooling, nextjs, orpc,
testing) say how this repo does each thing and link the page it follows; read the link before
building. A changed convention changes its row in the same commit. No row without a link.

**Drive what the player sees.** The page runs in a browser, driven with
[agent-browser](https://github.com/vercel-labs/agent-browser). Parallel agents pass their own
`--session <name>`. Locate by `snapshot -i` refs or `find role … --name`, never `find text`. A
background tab gets no animation frames: `agent-browser tab keep live`.

> **Use an empty temporary save root.** Boot drains queued work at once, even with autopilot off,
> and an existing company can launch paid runs: ask before a dev launch on the real `~/.idlebiz`
> (which refuses to boot while the installed app holds it).

```sh
IDLEBIZ_ROOT_DIR="$(mktemp -d)" pnpm dev:browser
agent-browser open http://localhost:31100/   # each visit takes a one-time handoff, signed in
agent-browser snapshot
```

On a Mac, `IDLEBIZ_STAND_IN=1` beside that root runs every turn on the stand-in model and bills
nothing. Nothing drives the Electron window itself (fuses turn inspection off): look at it by eye.
Headless Phaser can stall on boot; step it:

```sh
agent-browser eval 'window.__game.scene.start("office")'
agent-browser eval 'window.__game.loop.step(performance.now())'
```

**Keep evidence.** `pnpm prove <flow>` drives a screen in Chromium and writes `.evidence/<flow>/`
(`before.png`, `after.png`, `a11y.txt`, `result.json`), which the PR cites; `--list` is the map,
`--all` runs each. It needs `pnpm dev:web` (`PORT` moves both) or `pnpm dev:browser` on an empty
root already up, and `PROVE_CHROMIUM` where Playwright's own is missing. It is no gate: CI skips it.
Changed a screen with no flow? Add one to `scripts/prove/flows.ts`.

| Surface                                | How to reach it                                              | CLI needed? |
| -------------------------------------- | ------------------------------------------------------------ | ----------- |
| `apps/web` landing                     | `pnpm dev:web`, `pnpm prove landing-…`                       | no          |
| Onboarding (first screens)             | `pnpm dev:browser` on an empty root, `pnpm prove founding-…` | no          |
| Office, HUD, dialogue, teams, products | finish onboarding                                            | **yes**     |
| The same, on the stand-in model        | `IDLEBIZ_STAND_IN=1 pnpm dev:browser` on a Mac               | no          |

Founding is a real run (`server/agents/onboarding.ts`) and founds nothing with no hires back, so
the third row is a hard gate. There is no seeded save.

## Tests

No test needs a window or Phaser. The shell's native parts are held by its node suites and the
two smokes, and looked at by hand.

- `pnpm --filter idlebiz test`: main, under temporary save roots, real loopback and sockets, the
  page's router, every verb, and a whole office loop (`commands/founder.cycle.test.ts`). A test
  opens its save with `tempSave`/`freshSave` and founds Acme with `foundAcme`
  (`server/test-support/save.ts`); `server/paths.ts` refuses a path before a save is open.
- On a Mac: `@repo/sandbox` runs the profile on canaries (`machine.mac.test.ts`), main runs
  `sandbox.mac.test.ts` and `shell-path.test.ts`, and the gate suites (`server/agents/claude-gate`,
  `codex-gate`, `browser-gate`) drive the real CLIs, sandboxed, against a stand-in model: they
  fail if a command nests a sandbox, escapes it, starts a founder's MCP server or rewrites their
  config. All skip elsewhere.
- `@repo/agent-driver`: an ACP turn against stand-in agents. `@repo/desktop`: page geometry and
  state, the shell's pure parts, the pack's refusals.
- Root `pnpm test` runs every suite through turbo, `TEST_CONCURRENCY` (default 4) at a time;
  main's and the sandbox's suites get the whole env, so `CLAUDE_BIN`, `CODEX_BIN`, TMPDIR and
  `SSH_AUTH_SOCK` reach them.

## Configuration

Nothing is required; each missing key disables one feature.

- Keys live in the macOS Keychain (a development launch's in `<root>/vault.json`), entered in the
  app ([Keys](docs/keys.md)).
- The shell and dev host drop every `NODE_*` and `OPENSSL_*` var before main; runs inherit main's
  env less credential-shaped names ([Runs](docs/runs.md#a-runs-env-login-and-notes)). A packaged
  launch takes HOME, SHELL, USER, LOGNAME, TMPDIR and PATH from the system and drops these switches:
- `CLAUDE_BIN` / `CODEX_BIN`: CLI paths, for a dev main and the gate suites.
- `IDLEBIZ_COUNT_TEST_MONEY=1`: counts test-mode Stripe charges, for an end-to-end revenue bet on
  a test key (`server/company/metrics.ts`).
- `IDLEBIZ_ROOT_DIR`: the save root (default `~/.idlebiz`); the packaged app takes `--root=`.
- `IDLEBIZ_STAND_IN=1`: `pnpm dev:browser` only, never on `~/.idlebiz`.
- The root `.env` (`.env.example`) is release-only ([Packaging](docs/packaging.md)).

## Map

```
apps/desktop/   Electron shell (src/shell/), office page (src/renderer/), pack and smokes (scripts/)
apps/cli/       idlebiz: main (src/server/), company verbs (src/commands/), dev host, resources/
apps/web/       landing page (Next.js on Vercel)
packages/       domain (shared vocabulary), contract (page API), agent-driver (ACP runtime),
                sandbox (Seatbelt), px-kit (pixel UI kit)
scripts/        prove (evidence of what a player sees)
.agents/skills/ practices-* (the upstream practice behind each convention)
```

`apps/cli/src/server/` groups main by concern: `store/`, `agents/`, `prompts/`, `tools/`,
`company/`, `page/`, `app/`, `mail/`, `orders/`, `stripe/`, `vercel/`, `printful/`, `vault/`,
`relay/`, `lib/`. File by file: [docs/map.md](docs/map.md).

## How it works

- [The save and the store](docs/save.md): the save, activity, running state, the company's tools.
- [Bets steer the company](docs/bets.md): verdict, window, mark, revenue, allocation, replay.
- [How a product earns](docs/earning.md): business models, checking who paid, action cards.
- [Runs](docs/runs.md): env, login, team notes, failures and rests, IdleBiz's skills.
- [The sandbox](docs/sandbox.md): what a run reads, writes and reaches; what stays open.
- [Keys and what spends them](docs/keys.md): signed tools, Vercel, Stripe, Printful, reset.
- [The app](docs/app.md): page, shell and main, the siblings, renderer state, the budget.
- [Packaging and release](docs/packaging.md): pack, sign, notarize, release, smokes.
- [Map](docs/map.md): every folder, file by file.

## Traps that fail silently

- **sandbox-exec cannot nest**: a sandbox started inside ours makes every command fail. claude's
  own is forced off (`packages/agent-driver/src/registry.ts`), Chrome runs with
  `AGENT_BROWSER_ARGS=--no-sandbox`, codex runs in `agent-full-access`. Both ACP adapters and the
  SDK are pinned exactly in the `pnpm-workspace.yaml` catalog: a bump must pass the claude and
  codex gate suites on a Mac ([Tests](#tests)), since the boot check cannot see a runner's sandbox.
- **A utility beats the px-kit**: kit classes sit in Tailwind's `components` layer, so
  `text-[12px]` on a `.px-btn` wins. Check `packages/px-kit/px-kit.css` before adding a utility to
  a kit element; use a kit modifier (`.px-hint-danger`) and kit colour tokens instead.
  `renderer/px-kit-overrides.test.ts` catches literal class strings only, not ones built at
  runtime. Icons are glyphs: size them with `.px-icon`.
- **The office's art and collision don't know each other**: `renderer/game/office-design.json`
  holds sprites over a 16px collision grid; `office-layout.test.ts` checks only schema, art and
  reachability. The body probe is 16x12 under a 32x64 sprite, so a hand edit can stand a character
  in the void or behind furniture. `walkGridOf` (`renderer/game/office-grid.ts`) also makes seats
  solid and seals floor no body can probe.
