# AGENTS.md

**IdleBiz** is a retro RPG-style idle business sim where the employees are the player's own
coding CLIs. `apps/desktop` is an Electron shell around the office page; `apps/cli` is the
`idlebiz` binary, whose `idlebiz serve` is main: it spawns real `claude` / `codex` sessions and
saves the company as markdown under `~/.idlebiz/`. Every other `idlebiz` verb is a company tool
runs call. `apps/web` is the landing page; the app sends it nothing.

This file holds the premises and decisions, each with its reason, then the workflow, the map and
the traps. Each mechanic is told once under `docs/` ([How it works](#how-it-works)). Change a
mechanic there, a decision here. READMEs link into them, never retell.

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

## Premises

- **Two programs.** `apps/desktop`: an Electron shell (`src/shell`) around the office page (Vite +
  React + Phaser). `apps/cli`: the `idlebiz` binary, whose `idlebiz serve` is main (the save, the
  keys, the runs), the shell's one child over stdio. Founder verbs (`status`, `inbox`, `approve`…)
  call the running main as the window does; every other verb is a company tool a run types.
- **The save is human-readable markdown**: agentcompanies/v1 packages under `~/.idlebiz/company/`.
  One save per root, so no record carries a company id.
- **No users yet, so no adoption code.** A save stamped at any other format is refused (a newer
  build's would lose what it added; an older one is pre-release). A format bump resets every save.
- **A session is check in, sign off, leave.** Autopilot is on from founding; the Mac stays out of
  idle sleep only while a run is in flight, never past a closed lid.
- **The app runs with its window closed**: only what waits on the founder reaches them, as a
  notification and a menu-bar item that opens the window on it. Answers are given in the window.
- **The budget is usage at API prices**, not what the founder's plan bills, so nothing calls it
  spend.
- **Single-player.** The replay sees only this company's bets; no ledger leaves the machine.
- **IdleBiz is free.** No pricing, license or revenue share.
- **Runs load IdleBiz's skills and none of the founder's.** A skill is a folder in
  `apps/cli/resources/skills` and nothing else: no code names one, and main lays them out at each
  boot the way both runners want. The `adding-know-how` skill says how to turn a find into one. No test renders a skill from
  `server/tool-specs.ts`, so a change to a tool or rule a skill cites changes it in the same commit.
- **Character sheets and busts** are curated files at `apps/desktop/public/characters`, cut by
  `@repo/domain/character-frame` and picked by `@repo/domain/character-seed`: changing either
  changes every saved face. Source workspace: `/Users/kyh/Desktop/vg/office`, outside the repo.
- **The game reads as a handheld RPG but never names one**: no "Pokémon"/"poke" anywhere.

## Steering

- **Bets steer the company**: one hypothesis about one real number of one product, with a spend
  cap and a window.
- **The evaluator judges, never the team**: no tool declares a win. A target has a floor, below
  which the founder's clicks or one charge would win it. Wins steer the allocator and the replay.
- **Dollars outrank visitors**: money scores by what it cost to bring in, never by the target its
  lead chose, and a product that won visitors has its next bet on revenue.
- **A bet counts only what carries its mark** (a landing path, a payment's tag), so bets on one
  product never claim each other's results.
- **Only money somebody paid counts**: test-mode money counts nowhere unless a developer opts in.
- **Idle hands only spend against a fundable bet.** `allocate` decides every run; the scheduler
  carries it out. Unfunded work is only routines (work that recurs by nature), founder pings and
  event wakes.
- **A step only the founder can take never freezes its bet**: work goes on beside it, one run at a
  time, until a run finds nothing left to do. A question, an approval or a connection does.
- **Events wake the lead, not a clock**: a sale, a failed deploy or a mail waits on main's event
  feed and wakes a free lead at most every 10 minutes and 4 times an hour. No cron check-in.
- **The policy is data, retuned by replay.** Steering goes in the policy, never into prompts as
  advice; briefs carry the ledger as facts.
- **Prose a run reads lives in `server/prompts/`.** The store and scheduler author no text.
- **A session is a task's; memory is what was written down.** A new task starts fresh and only an
  unfinished one resumes, since a session carried on for good costs more each run, summarizes its
  instructions away and hides what an employee knows from everyone, the founder included.
- **The library is the company's memory, an employee's folder their own**: `founder.md`, `brand.md`,
  `plan.md` and `lessons.md` open every task, with the employee's `MEMORY.md`; the rest is listed.
  Plain files runs write, not a tool, and main reads only plain files there.
- **Every closed bet leaves a lesson**: the lead writes what it taught before opening the next.
- **Whop sits beside Stripe, never instead of it**: it hosts files and lessons and lets buyers in
  while the Mac sleeps, so nothing sold there needs an unlock page or a founder to deliver it. An
  app's own unlock stays Stripe's. It lists nothing in a marketplace, so it brings no buyers.
- **What only a human can do is an action card**: agents propose the step rather than stall.
- **Everyone who pays gets what they paid for**: no link sells what nothing delivers, main opens
  the unlock page before it is sold through and before each buyer is mailed their way back in, and
  a retired product's subscriptions stop at the end of the period paid for. Only the founder
  retires a product people subscribe to.
- **The company mails as itself, from one address the founder owns**: every mail a run writes is
  held whole for sign-off (main's own note to a buyer goes under the link's), the inbox is polled (nothing reaches main from the internet), and each mail is
  framed as its sender's words.
- **No tool buys a domain**: it spends the founder's money and names them registrant. The team
  prices one, the founder buys it from a card, and `attach_domain` wires it.
- **A product's database URL never reaches a run**: main makes it on the founder's Neon account and
  hands it to Vercel as a server-only `DATABASE_URL`.
- **The contact book is main's**, fed only by mail and paid checkouts; runs only add notes.
- **VC sells information, never investment**: securities are regulated and Stripe forbids them.

## Security

- **Two boundaries hold a run**: the Seatbelt sandbox decides what it reads, writes and reaches;
  the vault keeps keys in main and runs every step that spends them there, after sign-off.
- **The sandbox allows by default and denies by name**, since Chrome, claude, codex and node need
  what each macOS update moves. Each closing rule is held by `profile.test.ts`, a Mac canary, or
  both. No library fits: sandbox-runtime and Sandcastle deny by default and expose the Keychain.
- **The runner's own judge, never a policy of ours**: claude's auto mode and codex's asks decide
  what a command may do. A command list is a tripwire, not a boundary, so IdleBiz keeps none.
- **The sandbox is its own package** (`@repo/sandbox`), knowing nothing of main.
- **No run starts unsandboxed**: the sandbox also makes each run's socket its own.
- **Who calls the company is the socket, not a secret**: runs can read each other's env, never
  reach each other's socket, so no teammate calls lead-only tools as the lead.
- **Keys stay in main; what spends them runs there**, as a tool, once the founder signs off.
- **A standing sign-off answers, never skips, the hold**: the grant, the workspace held alone and
  the room's line still happen per call. Per rule, never one switch: a bad payment link can close
  the founder's Stripe account, a bad deploy only embarrass them.
- **Stripe Projects makes the keys, main holds them**: the founder approves Vercel, Stripe, Resend
  and Neon in a browser and pastes nothing. Main asks for free plans only, runs Stripe's CLI in a
  home of its own no run reads (its login can make any key), and gives each product a Vercel
  project and token that reach no other. An existing Vercel project cannot be bound, by Stripe's
  design. Whop and Printful are not in its catalog, so theirs are pasted.
- **The vault is the login keychain, one item a key**, read by the shell, never main: the founder
  can see and delete it, and it prompts any other program. Not the data-protection keychain (needs
  a provisioning profile). A development launch keeps a plain file, to avoid prompts per rebuild.
- **Who the founder is comes from the system, never launchd's env** (`launchctl setenv` reaches
  every app): the packaged shell hands main the account's HOME, SHELL, user, TMPDIR and system
  PATH, the save only from `--root=`, and unsandboxed children get `unsandboxedEnv`, never main's.
- **A run signs in as the founder's CLI on their model and loads nothing else of theirs**: their
  MCP servers act as them, and project settings are what a run could plant for the next.
- **Nothing pushes code.** Git in a workspace obeys what a run left there; the founder pushes by
  hand from a fresh clone.
- **The Developer ID is a login**: whoever holds it ships code to every install. It stays in the
  founder's keychain; the notary key stays out of every run's reach; neither sits in the checkout.
- **What the boundaries leave open is listed** in `docs/sandbox.md`'s "What stays open".

## Code

- **Strict TS**: no `any`, no `!`, no `as` but `as const` (parse at the boundary or narrow).
  Kebab-case filenames. Make illegal states unrepresentable.
- **Lint and the compiler are clean gates** (ultracite core, react, anti-slop, landmines; every rule
  an error). Fix code, don't add overrides; a disable comment states why. Rules set otherwise:
  `require-safety-comment-for-type-assertion` (no assertion survives `consistent-type-assertions`),
  `no-await-in-loop` (ordered turns), `consistent-return` (`T | undefined` helpers),
  `no-confusing-void-expression` (`() => set(x)` handlers), `promise-function-async` and
  `strict-void-return` (the promise rules cover them), `strict-boolean-expressions` (optional
  checks) are off; `no-floating-promises` allows `describe`/`it`; `switch-exhaustiveness-check`
  takes a `default`; `import/extensions` is on everywhere, since node strips types and resolves no
  extensionless import; landmines keeps raised timeouts for the gate, stand-in and Mac sandbox
  suites and three fixed waits in `machine.mac.test.ts`; `no-test-doubles` is off for the
  renderer's `report-fault` and `state/store` suites, whose fetch is main's real router.
- **`process.env` is read only in an `env.ts`**, one per runtime (`node/no-process-env`), so what a
  process takes from its environment is a list to review. `inheritedEnv` is that environment whole:
  the callers that spawn a child still filter it.
- **Scripts live in the root `scripts/`.** One stays in its workspace only when it is a step of that
  workspace's own command, or runs on its code and packages.
- **Aliases are `#/` subpath imports**, never tsconfig `paths`: one map Node, tsrs, Turbopack and
  Vite all read.
- **No prose comments**: a comment is a directive, a one-line `// WARNING:` or TSDoc on an export;
  reasons live here, in `docs/` or in the commit.
- **A function that owes a named shape or a union says so in its return type**; any other is
  inferred. `satisfies` pins a value whose narrow type is read later. A switch naming every case ends in `default: return unreachable(x)`.
- **Tests are node tests of substantial logic only** (`node --test`, `node:assert/strict`): no
  component tests, no vitest. Screen logic lives in a `.ts` beside it.
  `practices-testing` says how. `pnpm e2e` is the end-to-end tests, run by hand, never in CI.
- **Tests run the real thing**: requests go through strict MSW (`test-support/network.ts`), spies
  only observe, waits are on signals, each `.test.ts` sits beside its subject. Packages export
  entrypoints by name, never `./*`. Suites pass as root in a container: a refused write is a path
  in the way (`refused-writes.ts`), a zombie counts as gone (`processes.ts`). `idlebiz`'s tests set
  `NODE_USE_ENV_PROXY=0` so `fetch` reaches MSW; no test reaches the network.
- **The store is one synchronous object.** One in-memory company (`store/state.ts`), its commands
  in a file per entity behind `store/store.ts`, never one store per entity and never async: its
  synchronous check-and-set is what makes the task lock correct.
- **Every write is whole; few are durable**: only a file whose loss blocks the office or loses the
  founder's input is flushed (fully, on a Mac) before its rename.
- **A refusal is a sentence**: `RefusalError` worded for the agent; anything else is a fault.
- **A codec skips, never defaults**: a package its schema refuses is named in the load report.
- **A company tool is described once**, in `server/tool-specs.ts`.
- **News goes through `server/company/actions.ts`**; `postToRoom` (`server/company/room.ts`) is the
  room's only writer.
- **Two doors**: the page reaches main over its contract (session cookie, on a port the sandbox
  closes to runs), runs over the control plane.
- **The founder's commands are another view of main**: each verb calls the page's contract with a
  bearer from a host-only file, refused if a browser stamped the request. `approve`, a standing
  sign-off and `retire-product` need a terminal, which an agent's shell lacks.
- **The page's API is a contract** (`packages/contract`, zod, no parallel types); page and main
  ship together, so it may break freely.
- **Shell and main share the relay's schemas** from `idlebiz/host`, so a drifted end fails to compile.
- **Everything main says happened goes through `server/company/activity.ts`**. The activity log is
  an audit trail, not a query store.
- **Vocabularies are `as const` tuples**; types and zod enums derive from them.
- **`apps/cli` `dependencies` is exactly what the server ships**; bundled code is a devDependency.

## Surface parity

The same text in every kyh repo with more than one way in, up to the list of surfaces: change it in
`kyh/init` first, then copy it out.

- **A capability ships on every surface in the same change.** A surface is a way in to the product:
  an app, a command, a tool, an API, a published package. Adding, renaming or removing something, go
  through the list below and say in the PR what changed on each.
- **Define it once, in the contract**: input, output, permission, errors. A command and a tool for
  the same thing share its name and field names.
- **The words move too**: docs, skills, tool descriptions, `--help`, `/llms.txt`.
- **A gap needs its reason, in the surface's parity test.** The test fails on a capability the
  surface lacks, or has alone, without one. Fix a gap your change caused; report any other.

The surfaces here, each held to the contract by its `surface-parity.test.ts`:

- **The window and the founder's commands** (`commands/founder*.ts`) are two clients of
  `packages/contract`. `save.reset` is the window's alone.
- **Company tools** come from `server/tool-specs.ts`, for runs alone: never a founder's command,
  nor its name, since the tool would run in its place.

## UI

- **The renderer refetches, never mirrors.** An activity event names what moved;
  `renderer/state/activity-reducer.ts` (pure, exhaustive) turns it into a patch and keys to
  refetch. A patch cancels reads in flight, so a key an event patches is also one it refetches.
- **Every mutation goes through `useSubmission`**; no `void` on a call that can reject, no
  `mounted` refs. Reads are `useQuery` (or `queries.ts`); main's answer is held with `setAnswer`.
- **A component's state machine is one reducer** over a pure `next*` function, in a `.ts` beside
  it when worth a test. A lone value stays a `useState`.
- **React and Phaser talk through `renderer/game/office-port.ts`**; the scene reads the window's
  cache, so a boot asks main once.
- **Headless interactions come from Base UI**, skinned with px-kit (`renderer/ui/modal.tsx`,
  `choice-menu.tsx`). Composites learn items a render late: focus from a deferred effect and mark
  the default stop with `data-composite-item-active`.
- **Size and colour belong in px-kit as a class**, never a utility beside a kit class
  (`px-kit-overrides.test.ts` refuses one).
- **Some icons use OS fonts** (⚙ 💼 ☕ ❗ ⚠): VG5000 lacks them. Keep the vendored font unchanged.
- **The office is frozen data no tool authors**; art and collision are independent.

## The repo

- **No runner's sandbox runs inside ours**: sandbox-exec cannot nest.
- **One main per save**: boot claims the save before reading it.
- **An update lands between runs**: the shell downloads it, stops main as Quit does, then installs.
- **The shell is copied between sibling repos, never shared** (kyh/inteligir, kyh/init): fixes are
  ported by hand, per `docs/app.md`'s "What the siblings share".
- **Agents verify with no login and no bill**: suites drive the bundled CLIs, sandboxed, against a
  stand-in model on loopback; `pnpm check:mac` fails where a test would skip.
- **Mac-only checks and releases run on the owner's Mac** (`pnpm check:mac`, `release:publish`),
  never CI: macOS runners bill ~10x and the Developer ID lives there. Linux CI gates every change.
- **Updates are tested end to end** on two test packs signed by a throwaway identity, from a
  loopback feed; a release refuses a test pack, and one signed by an identity macOS trusts.
- **This file is the only agent guide**, read by claude and codex alike, so there is no `CLAUDE.md`:
  Claude Code skips `AGENTS.md` where one exists. It stays under 32 KiB (codex's read limit).

## Quickstart

```sh
pnpm install
pnpm verify        # typecheck · lint · knip · format · test · build
pnpm smoke         # the built server, over HTTP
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

## Cloud sessions

The same text in every kyh repo: change it in `kyh/init` first, then copy it out.

Start cloud sessions, on this repo alone or in a project thread, on the "kyh" cloud environment; any
other sets nothing up. Its setup script installs dependencies, writes `.env` from each `.env.example`
with fresh secrets, adds the user Postgres runs as (sessions are root) and links the Vercel Blob
stores without a real key. It starts no process: carry on from the quickstart. Whatever else a cloud
session needs goes there, not in a `SessionStart` hook, which project threads never run.

An app with a Vercel Blob store names it in its `.env.example`: `BLOB_STORE_ID` and, commented out,
`VERCEL_PROJECT_ID`, `VERCEL_ORG_ID` and `VERCEL_GIT_REPO_SLUG` (this repo's name). They are ids, not
secrets. The setup script links every app that has all four, so a new store needs those lines and no
change to the environment. Cloud sessions then read and write the live store. The script skips ids
that name another repo, so a new repo made from `kyh/init` never writes to init's store: replace all
four values, or delete the lines. Never add them where this guide's own rules forbid it.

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
every push to main and every PR, then `pnpm smoke`: keep the lists in step, and pin each action by
commit SHA. Vercel's build of `apps/web` is a second check.

`pnpm smoke` (`apps/cli/scripts/smoke.ts`) boots the built server on an empty temporary save and
checks, with no browser, its page, a sign-in, `idlebiz status` and a clean stop. It starts no run,
so it needs no CLI and works on Linux. It needs `pnpm build` first.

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
node never runs JSX. [Code](#code) has the rules set otherwise and what to write
instead of a prose comment or a test double. A disable, when a rule is truly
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

**Test it end to end.** `pnpm e2e <flow>` drives a screen in Chromium and writes `.evidence/<flow>/`
(`before.png`, `after.png`, `a11y.txt`, `result.json`), which the PR cites; `--list` is the map,
`--all` runs each. It needs `pnpm dev:web` (`PORT` moves both) or `pnpm dev:browser` on an empty
root already up, and `E2E_CHROMIUM` where Playwright's own is missing. It runs locally, not in CI.
Changed a screen with no flow? Add one to `scripts/e2e/flows.ts`.

| Surface                                | How to reach it                                            | CLI needed? |
| -------------------------------------- | ---------------------------------------------------------- | ----------- |
| `apps/web` landing                     | `pnpm dev:web`, `pnpm e2e landing-…`                       | no          |
| Onboarding (first screens)             | `pnpm dev:browser` on an empty root, `pnpm e2e founding-…` | no          |
| Office, HUD, dialogue, teams, products | finish onboarding                                          | **yes**     |
| The same, on the stand-in model        | `IDLEBIZ_STAND_IN=1 pnpm dev:browser` on a Mac             | no          |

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

- Keys live in the macOS Keychain (a development launch's in `<root>/vault.json`), made or
  entered in the app ([Keys](docs/keys.md)).
- The shell and dev host drop every `NODE_*` and `OPENSSL_*` var before main; runs inherit main's
  env less credential-shaped names ([Runs](docs/runs.md#a-runs-env-login-and-notes)). A packaged
  launch takes HOME, SHELL, USER, LOGNAME, TMPDIR and PATH from the system and drops these switches:
- `CLAUDE_BIN` / `CODEX_BIN`: CLI paths, for a dev main and the gate suites.
- `IDLEBIZ_COUNT_TEST_MONEY=1`: counts test-mode Stripe charges, for an end-to-end revenue bet on
  a test key (`server/company/metrics.ts`).
- `IDLEBIZ_WHOP_SANDBOX=1`: talks to Whop's sandbox, whose money counts only with
  `IDLEBIZ_COUNT_TEST_MONEY` (a sandbox key and a live one look alike, so nothing else tells them apart).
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
scripts/        e2e (end-to-end tests of what a player sees)
.agents/skills/ practices-* (the upstream practice behind each convention), adding-know-how (new
                skills for the employees)
```

`apps/cli/src/server/` groups main by concern: `store/`, `agents/`, `prompts/`, `tools/`,
`company/`, `page/`, `app/`, `mail/`, `orders/`, `stripe/`, `whop/`, `vercel/`, `stripe-projects/`, `neon/`, `printful/`,
`vault/`, `relay/`, `lib/`. File by file: [docs/map.md](docs/map.md).

## How it works

- [The save and the store](docs/save.md): the save, activity, running state, the company's tools.
- [Bets steer the company](docs/bets.md): verdict, window, mark, revenue, allocation, replay.
- [How a product earns](docs/earning.md): business models, checking who paid, action cards.
- [Runs](docs/runs.md): env, login, team notes, failures and rests, IdleBiz's skills.
- [The sandbox](docs/sandbox.md): what a run reads, writes and reaches; what stays open.
- [Keys and what spends them](docs/keys.md): signed tools, Vercel, Stripe, Whop, Printful, reset.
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
