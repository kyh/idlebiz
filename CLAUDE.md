# IdleBiz

Electron game where AI employees, real `claude` / `codex` CLI sessions, operate a business. This
file holds the premises and decisions, each with its reason. `AGENTS.md` (imported at the end)
holds the workflow, the map and the traps; `docs/` holds how each mechanic works, one file an
area. Change a mechanic in `docs/`, a decision here. READMEs link into them, never retell.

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
- **Runs load IdleBiz's skills and none of the founder's.** No test renders a skill from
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
- **A bet counts only what carries its mark** (a landing path, a payment's tag), so bets on one
  product never claim each other's results.
- **Only money somebody paid counts**: test-mode money counts nowhere unless a developer opts in.
- **Idle hands only spend against a fundable bet.** `allocate` decides every run; the scheduler
  carries it out. Unfunded work is only routines (work that recurs by nature), founder pings and
  event wakes.
- **Events wake the lead, not a clock**: a sale, a failed deploy or a mail waits on main's event
  feed and wakes a free lead at most every 10 minutes and 4 times an hour. No cron check-in.
- **The policy is data, retuned by replay.** Steering goes in the policy, never into prompts as
  advice; briefs carry the ledger as facts.
- **Prose a run reads lives in `server/prompts/`.** The store and scheduler author no text.
- **The library is the company's memory**: `brand.md` and `plan.md` open every task; the rest is
  shared research. Plain files runs write, not a tool, and main reads only plain files there.
- **What only a human can do is an action card**: agents propose the step rather than stall.
- **The company mails as itself, from one address the founder owns**: every mail is held whole
  for sign-off, the inbox is polled (nothing reaches main from the internet), and each mail is
  framed as its sender's words.
- **No tool buys a domain**: it spends the founder's money and names them registrant. The team
  prices one, the founder buys it from a card, and `attach_domain` wires it.
- **A product's database URL never reaches a run**: main makes it with the founder's Neon key and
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
- **Aliases are `#/` subpath imports**, never tsconfig `paths`: one map Node, tsc, Turbopack and
  Vite all read.
- **No prose comments, no annotated return types**: a comment is a directive, a one-line
  `// WARNING:` or TSDoc on an export; reasons live here, in `docs/` or in the commit. Pin a
  contract with `satisfies`. A switch naming every case ends in `default: return unreachable(x)`.
- **Tests are node tests of substantial logic only** (`node --test`, `node:assert/strict`): no
  component tests, no e2e suite, no vitest. Screen logic lives in a `.ts` beside it.
  `practices-testing` says how. `pnpm prove` keeps screenshots of a change, never gates one.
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
- **News goes through `server/company/actions.ts`**, whose `postToRoom` is the room's only writer.
- **Two doors**: the page reaches main over its contract (session cookie, on a port the sandbox
  closes to runs), runs over the control plane.
- **The founder's commands are another view of main**: each verb calls the page's contract with a
  bearer from a host-only file, refused if a browser stamped the request. `approve` needs a
  terminal, which an agent's shell lacks.
- **The page's API is a contract** (`packages/contract`, zod, no parallel types); page and main
  ship together, so it may break freely.
- **Shell and main share the relay's schemas** from `idlebiz/host`, so a drifted end fails to compile.
- **Everything main says happened goes through `server/company/activity.ts`**. The activity log is
  an audit trail, not a query store.
- **Vocabularies are `as const` tuples**; types and zod enums derive from them.
- **`apps/cli` `dependencies` is exactly what the server ships**; bundled code is a devDependency.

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
- **AGENTS.md stays under 32 KiB** (codex's read limit) and holds only workflow, map and traps.

@AGENTS.md
