# IdleBiz

Electron game where AI employees — real `claude` / `codex` CLI sessions — operate a business. This
file holds the premises and the decisions, each in a line or two with its reason. The workflow and
the map are `AGENTS.md`'s, imported at the end, and how each mechanic works is `docs/`'s, one file
an area, each described there once: change a mechanic there, and a decision here. The READMEs
orient a reader and link into them, never telling a mechanic again.

## Premises

- **Two programs.** `apps/desktop` is the app the founder installs: an Electron shell
  (`src/shell`) around the office page (Vite + React + Phaser). `apps/cli` is the `idlebiz` binary:
  `idlebiz serve` is main, the node process that owns the save, the keys and the runs, the shell's
  one child, reached over its stdio. The founder's verbs (`idlebiz status`, `inbox`, `approve`…)
  call the main running, as the window does; every other verb is a company tool an employee types
  in its shell (`idlebiz message-team '{"text":"…"}'`).
- **The save is human-readable markdown**: agentcompanies/v1 packages under `~/.idlebiz/company/`.
  A root holds one save or none, so no record carries a company id.
- **No users yet, so no adoption code.** A save stamped at any format but this build's is refused:
  a newer one because writers rebuild files from what they understand, so opening it would drop
  what that build added; an older one because a pre-release build made it. A format bump resets
  every save, and the first migration is written once a bump would strand someone's.
- **A session is check in, sign off, leave.** Autopilot is on from founding, and the Mac is kept
  out of idle sleep only while a run is in flight, never past a closed lid.
- **The app runs with its window closed, mostly**: what waits on the founder reaches them as a
  notification and a menu-bar item that opens the window on it, and only that, so a closed window
  never stalls the office unseen nor buzzes for routine work. The answer is always given in the
  window, where the card is read.
- **The budget is usage at API prices**: what the runs would cost billed per token, not what the
  founder's plan bills, so nothing calls it spend.
- **Single-player.** The replay only ever sees this company's bets, and no ledger leaves the
  machine.
- **Employee runs load IdleBiz's own skills and none of the founder's.** A skill is prose no test
  renders from `server/tool-specs.ts`, so a change to a tool or rule one cites (a bet's floor, the
  unlock's key) changes that skill in the same commit.
- **Employee character sheets** and their busts are the page's own files, curated and served as
  they are, at `apps/desktop/public/characters`: the office cuts its anims from each sheet by
  `@repo/domain/character-frame`, and `@repo/domain/character-seed` maps a saved sprite seed to
  its sheet, so changing either changes every saved face. Their source workspace lives outside the
  repo at `/Users/kyh/Desktop/vg/office`.
- **The game reads as a handheld RPG but never names one**: no "Pokémon"/"poke" in code,
  comments, copy or docs.

## Steering

- **Bets steer the company**, each one hypothesis about one real number of one product, with a
  spend cap and a window.
- **The evaluator judges, never the team**: no tool lets an agent declare a win. A target has a
  floor, since under it the founder's own clicks or one charge would win the bet, and a win steers
  the allocator and the replay.
- **A bet counts only what carries its mark**, a landing path or a payment's tag, so any number of
  bets run on one product and none can claim another's result.
- **Only money somebody paid counts**: test-mode money (a test card, `stripe trigger`) counts
  nowhere unless a developer opts in for an end-to-end run.
- **Idle hands only spend against a fundable bet.** `allocate` decides where every run goes and
  the scheduler only carries it out. Routines, founder pings and event wakes are the only unfunded
  work, and a routine is only work that recurs by nature: reviewing or marketing the business is a
  bet's job.
- **What happens wakes the lead, not a clock**: a sale, a failed deploy or a customer's mail waits
  on an event feed main fills from what it already reads, and wakes the lead once it is free, at
  most every 10 minutes and 4 times an hour, so a flood cannot bill a run each. No cron check-in:
  `allocate` already re-plans every tick, and a check-in would be advice in a prompt.
- **The policy is data, retuned by replay.** Steering changes go in the policy, not into prompts
  as advice: briefs carry the ledger as facts only.
- **Prose an employee reads lives in `server/prompts/`.** The store persists it and the scheduler
  gathers what it is grounded in; neither authors text.
- **The company knows itself through its library**: `brand.md` and `plan.md` open every run's
  task, so each teammate speaks with one voice and works toward one plan, and the rest is the
  team's shared research. It is plain files runs write, not a tool: knowledge is the team's to
  shape, and main reads only plain files there, since any run could plant a link.
- **What only a human can do is an action card**: the agents propose the step rather than stall,
  and keep questions rare.
- **The company mails as itself, from one address the founder owns**: every mail is held under
  its own rule, whole, since a sent mail can't be taken back and carries the founder's domain;
  the inbox is polled, not pushed, since nothing reaches main from the internet; and each mail is
  framed as its sender's words, since anyone can write it.
- **No tool buys a domain**: registering spends the founder's money and names them as
  registrant, whose address IdleBiz would otherwise keep, so the team finds and prices one and the
  founder buys it from an action card; attaching it is a tool.
- **A product's database URL never reaches a run**: main makes it with the founder's Neon key and
  hands it to Vercel as a server-only value, so a run builds against `process.env.DATABASE_URL`
  and no workspace file or prompt can leak a credential to the founder's data.
- **The contact book is main's, fed by what it already reads**: mail in, mail out and paid
  checkouts make a person, never a run's word, so nobody is invented into it; runs only add notes.
- **VC sells information, never investment**: taking money as an investment or selling a security
  is regulated, and Stripe forbids it.

## Security

- **Two boundaries hold a run**, since a run is a real CLI session running as the founder's OS
  user: the Seatbelt sandbox decides what it reads, writes and reaches on this machine, and the
  vault keeps IdleBiz's keys in main and runs every step that spends them there, once the founder
  signs off.
- **The sandbox allows by default and denies by name**: a run hosts Chrome, claude, codex and node
  toolchains, whose system needs move with each macOS, and a profile that denied by default would
  break runs an update later. So each rule that closes something is held by a test: its line in
  `profile.test.ts`, a canary a Mac runs, or both. No library sandboxes so: sandbox-runtime and
  Sandcastle deny by default, let every run reach the Keychain and take no rule of ours.
- **The runner's own judge, never a policy of ours**: claude's auto mode and codex's own asks
  decide what a command may do. A command list is a tripwire a script walks past, and a third
  boundary it is not, so IdleBiz keeps none.
- **The sandbox is a package of its own** (`@repo/sandbox`) that knows nothing of main: main hands
  it the save, its keys' file and its ports, so the boundary is read, changed and tested alone.
- **No run starts unsandboxed**: the sandbox is one boundary, and also what makes a run's socket
  its own.
- **Who calls the company is the socket, not a secret**: any run can read a teammate's env, token
  included, but never reach its socket, so no teammate calls lead-only tools as the lead.
- **Keys stay in main; what spends them runs there.** No key reaches a run's env; a step that needs
  one is a tool main runs once the founder signs off on the action it names.
- **A standing sign-off answers, never skips, the hold**: the founder may approve every call
  under a rule in advance, so a closed window doesn't stall the office, but it answers each held
  call through their own Approve, so the grant, the workspace held alone and the room's line are
  what a click gives. Per rule, never one switch: a payment link nobody read can close the
  founder's Stripe account, a deploy only embarrass them.
- **The vault is the login keychain, one item a key**, read by the shell, never main: macOS's own
  store, which the founder can see and delete, and which prompts any other program, a run's
  `security` too. Not the data-protection keychain, which needs a provisioning profile no ad-hoc
  pack carries, so no smoke could hold it. A development launch keeps a plain file instead, since
  an ad-hoc shell would meet a prompt after every rebuild.
- **Who the founder is comes from the system, never launchd's env**: `launchctl setenv` from any
  process of the founder's sets the env of every app opened after it, so the packaged shell gives
  main the account's HOME, SHELL and user, macOS's TMPDIR and the system PATH, its save only from
  `--root=` and none of a developer's switches, and the login shell, the installer and `git init`
  main starts outside a sandbox start on the account's names, the locale and what each is handed
  (`unsandboxedEnv`), never main's env whole.
- **A run signs in as the founder's CLI, on the model they picked, and loads nothing else of
  theirs**: their MCP servers and connectors act signed in as the founder, and a project's settings
  are what a run could write for the next to load.
- **Nothing pushes code.** The founder pushes by hand from a fresh clone: git inside a workspace
  obeys what a run left there, unsandboxed, as the founder.
- **The Developer ID is a login**: Squirrel.Mac installs only an update signed by the identity
  the installed app is, so whoever holds the Developer ID's key ships code to every install. It
  stays in the founder's login keychain, which prompts any run that asks for it, the notary key
  stays where the sandbox keeps it from every run, and neither ever sits in the checkout.
- **What the boundaries leave open is listed**, on purpose or for want of a rule, in
  `docs/sandbox.md`'s "What stays open".

## Code

- **Strict TS everywhere** — no `any`, no non-null `!`, no `as` but `as const` (parse at the
  boundary or narrow with a guard). Kebab-case filenames. Make illegal states unrepresentable.
- **Lint and the compiler are clean gates**: ultracite's core, react, anti-slop and landmines
  presets, every rule an error. Fix the code, don't add config overrides; a disable comment states
  why. The rules set otherwise, each for its reason:
  - `require-safety-comment-for-type-assertion` is off: it asks for a `// SAFETY:` comment that
    no-comments refuses, and no assertion needs one, since `consistent-type-assertions` refuses
    every one (`as const` asserts no other type and stays legal).
  - `no-await-in-loop` is off: sequential awaits are deliberate (ordered agent turns, paced writes).
  - `consistent-return` is off: a bare `return` in a `T | undefined` helper is deliberate.
  - `no-confusing-void-expression` is off: `() => set(x)` is the house style for handlers.
  - `no-floating-promises` lets `node:test`'s `describe` and `it` go unawaited: the runner awaits
    each, and its own docs call them so.
  - `promise-function-async`, `strict-void-return` are off: a dropped or misplaced promise is
    `no-floating-promises`' and `no-misused-promises`' to catch.
  - `strict-boolean-expressions` is off: truthiness checks on optionals are idiomatic here.
  - `switch-exhaustiveness-check` takes a `default` as exhaustive: a default is how a consumer says
    every other kind means nothing to it.
  - `import/extensions` is on everywhere, for relative and `#/` imports: node runs the scripts by
    stripping types, where an extensionless import, which `tsc` passes, fails only
    when the pack or a smoke runs, and one rule for the whole repo leaves nothing to track.
  - landmines' allow maps: the gate, stand-in-runner and Mac sandbox suites keep their raised
    timeouts, since each drives a real CLI or macOS service; and `machine.mac.test.ts` keeps three
    fixed waits that watch for something not happening, which no signal shows.
  - `no-test-doubles` is off for the renderer's `report-fault` and `state/store` suites: the page
    calls main at a path relative to its origin, which Node's fetch cannot take, so they hand the
    page the real router as its fetch (happy-dom, which can, breaks on main's event stream).
- **Aliases are `#/` subpath imports, never tsconfig `paths`**: one `package.json` `imports` map
  that Node, `tsc`, Turbopack and Vite all read, where `paths` is TypeScript's alone.
- **No prose comments, no annotated return types** (landmines): a comment is a functional
  directive, a single-line `// WARNING:` for a dangerous recurring footgun, or TSDoc on an export,
  and a reason lives here, in `docs/` or in the commit. A return type is inferred: pin a contract
  with `satisfies` at the return or a typed variable, which recursion needs. A switch that names
  every case ends in `default: return unreachable(x)` (`@repo/domain/errors`), so a case added to
  the union fails to compile there.
- **Tests are node tests of substantial logic, and nothing else** (`node --test`,
  `node:assert/strict`): no component tests, no end-to-end suite, no vitest. A component's or a
  screen's logic lives in a `.ts` beside it for a node test to reach; what the player sees is
  driven live and looked at. `practices-testing` says how and links each guide.
- **Tests run the real thing**: requests are answered through MSW (`test-support/network.ts`,
  strict, so one nothing answers fails), spies only observe, a wait is on a signal, and a test is
  a `.test.ts` beside its subject. A package exports each entrypoint by name, never `./*`.
  Suites pass as root in a container too: a save that refuses a write is a path in the way
  (`test-support/refused-writes.ts`), never a file mode, which root writes through; and a
  process counts as gone once it is a zombie (`test-support/processes.ts`), since a container's
  PID 1 may reap nothing. `idlebiz`'s test script sets `NODE_USE_ENV_PROXY=0`, since Node's
  env proxy routes `fetch` past MSW, and a test never reaches the network.
- **The store is one synchronous object.** One in-memory company (`store/state.ts`), its commands
  in a file per entity behind `store/store.ts`, never one store per entity and never async: its
  synchronous check-and-set is what makes the task lock correct.
- **Every write is whole; few are durable.** No reader sees half a file, but only one whose loss
  blocks the office or loses what the founder gave is flushed before its rename: on the Mac the
  flush is a full one, which the synchronous store waits on.
- **A refusal is a sentence.** The store refuses with a `RefusalError` worded as what the agent
  should read; anything else thrown is a fault, reported to main's log.
- **A codec skips, never defaults.** A package its strict schema refuses is named in the load
  report, never read with a default.
- **A company tool is described once**, in `server/tool-specs.ts`, so the instructions, the verb
  and the server cannot disagree.
- **A change everyone should hear about goes through `server/company/actions.ts`**, whoever made
  it, and its `postToRoom` is the room's only writer, so the room agents read and #team hold the
  same lines and no office news reads as the founder's word.
- **Two doors, never one.** The page reaches main over its contract and the runs over the control
  plane: the page's door carries the founder's session cookie on a port the sandbox closes to every
  run.
- **The window is one view of main; the founder's commands are another.** Every founder verb
  calls the page's contract on a bearer main writes to a host-only file, taken only from a request
  no browser stamped, so the whole office is scriptable and testable without a window, and the
  founder's own agent can run it. A sign-off still wants a person: `approve` needs a terminal,
  which an agent's shell lacks.
- **The page's API is a contract** (`packages/contract`): declare the zod schema, never a parallel
  type. The page and main ship in one app, so it may break freely.
- **The shell and main share the relay's schemas**: the shell bundles them from `idlebiz/host`,
  so a method added, renamed or reshaped fails to compile at whichever end was not changed with it.
- **Everything main says happened goes through `server/company/activity.ts`**: a second emit path would
  be a listener somebody forgot.
- **The activity log is an audit trail, not a query store**: state that outlives a run is written
  where it is known.
- **Vocabularies are `as const` tuples** (`TASK_STATUSES`, `INTEGRATION_KINDS`,
  `BUSINESS_TYPE_IDS`, `RUNNER_IDS`): the type and the zod enum both derive from the tuple, so there
  is nothing to keep in sync.
- **`apps/cli` `dependencies` is exactly what the server ships**: what Vite bundles goes in
  `devDependencies`, or the app ships it for nothing.

## UI

- **The renderer mirrors main's state by asking again.** An activity event says what moved, never
  the entities: `renderer/state/activity-reducer.ts` (pure, exhaustive over the event kinds, so a
  new kind is a compile error, not a silent default) turns it into a patch and the query keys to
  refetch. A patch outranks every read in flight, which is cancelled rather than let land over it,
  so a key an event patches is also one it refetches, or what the cancelled read carried (a hire)
  is lost.
- **Every mutation goes through `useSubmission`** (`renderer/hooks/use-submission.ts`): a throw
  inside an action goes to the error boundary, so the hook returns failure as state. No `void` on
  a call that can reject, which drops its refusal unseen, and no hand-rolled `mounted` refs. A
  read is a `useQuery` (or one of the hooks over one in `queries.ts`), its failure state too, and
  main's answer to a change is held with `setAnswer`, which outranks reads in flight as a patch
  does.
- **A component's state machine is one reducer**: values that move together, or a transition
  with a name (a step, a mode, a send that lands), are one `useReducer` over a pure `next*`
  function, in a `.ts` beside it when a node test should walk it (`onboarding-flow.ts`), so no
  transition hides in a pair of setters. A lone value, or a draft that is null while closed, stays
  a `useState`.
- **React and the office scene talk through `renderer/game/office-port.ts`**, a typed vocabulary
  over Phaser's emitter. The scene reads main's state from the window's cache, so a boot asks main
  once for each answer.
- **Headless interactions come from Base UI** (`@base-ui/react/<part>`), skinned with px-kit:
  dialogs, choice windows and toggles are never hand-rolled (`renderer/ui/modal.tsx` and
  `renderer/ui/choice-menu.tsx` are the patterns). Its composites learn their items a render after
  mount, so focus them from a deferred effect and mark the default tab stop with
  `data-composite-item-active`, not `autoFocus`.
- **Size and colour belong in px-kit as a class, never per-component**: the kit is Tailwind's
  components layer, as Tailwind documents, so a utility beside a kit class would override it, and
  `px-kit-overrides.test.ts` refuses one.
- **Some icons deliberately use OS fonts.** VG5000 lacks recognizable equivalents for ⚙ settings,
  💼 company and ☕ idle; ❗ attention and ⚠ warnings keep their colour cues. Keep the vendored font
  unchanged.
- **The office is frozen data no tool authors**, and its art and collision are independent, so a
  hand edit to either can stand a character over the void or behind furniture.

## The repo

- **No runner's own sandbox runs inside ours**: sandbox-exec cannot nest, so claude's, codex's
  and Chrome's own are off.
- **One main per save**: boot claims the save before it reads it, so a second main refuses rather
  than run each task twice.
- **An update lands between runs**: it replaces the server main loads as it goes and the launcher
  the runs call, so the shell downloads it and Squirrel.Mac checks its signature while the office
  works, stops main as Quit does, and only then installs it and starts the app again.
- **The shell is copied between sibling repos, never shared.** kyh/inteligir and kyh/init each
  hold copies of this repo's files, and they diverge on purpose. No package holds them: each shell
  supervises its own server, or none, and each server drives its own ACP runtime, and public repos
  would need another to publish one from. A fix in one is ported to the others by hand, to what
  `docs/app.md`'s "What the siblings share" lists.
- **An agent verifies the app with no login and no bill**: the suites drive the CLIs the adapters
  bundle, sandboxed, against a stand-in model on loopback; only the model is replaced, its every
  switch is one the packaged shell drops, and `pnpm check:mac` fails where a test would skip.
- **What only a Mac runs, and every release, runs on the owner's Mac** (`pnpm check:mac`, then
  `release:publish`), never in CI: a macOS runner bills about ten times a Linux one, and the
  Developer ID that signs a release lives in that Mac's keychain. Linux CI gates every change;
  `check:mac` runs where a change reaches what only a Mac runs, and on main before a release, so a
  release is checked before it ships, not after.
- **An update is held end to end** on two test packs from a loopback feed, signed by a throwaway
  identity no Mac trusts, since Squirrel.Mac takes no update an ad-hoc app could be sure of. A test
  pack's feed and save live only in what `package.ts` writes into it (`app-update.yml`, and the
  save baked into its shell, since Squirrel relaunches with no arguments), and a release refuses
  one, as it refuses an identity macOS trusts.
- **AGENTS.md stays under 32 KiB**: codex reads AGENTS.md only that far (`project_doc_max_bytes`'s
  default) and Claude loads it, with this file, into every session. So it holds the workflow, the
  map and the traps, and each mechanic is a `docs/` file read by whoever changes it.

@AGENTS.md
