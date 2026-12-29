# Map

Paths are short, as in [AGENTS.md](../AGENTS.md), which holds the decisions. The tree
is AGENTS.md's [Map](../AGENTS.md#map); this is where each thing lives in it.

- `apps/desktop/src/shell` — the shell, Electron's main process: main started, booted and stopped
  (`index.ts`) and held between (`shell.ts`), the window over main's page, opened on the handoff
  main hands it, and its navigation pin (`window.ts`, `navigation.ts`), main as its one child
  (`main-process.ts`, over the relay's framing and schemas bundled from `idlebiz/host`;
  `runtime.ts` for where node and the server are), what main asks of a native app (`host.ts`:
  message boxes, the clipboard, Finder, opening a path or a URL, notifications; `tray.ts`,
  `login-item.ts`, `keep-awake.ts`, and the vault's Keychain items in `vault.ts`), its own updates
  (`updater.ts`), and main's log (`main-log.ts`, which the shell's own lines reach through
  `shell-log.ts`). The window has no preload, so the page reaches no IPC.
- `apps/desktop/src/renderer` — the office page: a React overlay (`ui/`) over a Phaser 4 scene
  (`game/`, with the office's geometry: `office-depth.ts` the draw bands,
  `office-layout-schema.ts` the shape of office-design.json, `office-grid.ts` walking as pure
  math), main's answers in one tanstack-query cache (`state/queries.ts`), the window's own state
  and main's events applied to that cache in `state/store.ts`, and main reached through `api.ts`,
  its events through `page-events.ts`, its log through `report-fault.ts`.
- `apps/desktop/scripts` — the pack: node fetched (`fetch-node.ts`), the server staged
  (`stage-server.ts`, as Resources/server), everything signed (`sign-resources.ts`), the bundle,
  notarization and a test pack (`package.ts`, through electron-builder), a test pack's refusals,
  config and feed (`update-test-pack.ts`), the release (`publish-release.sh`), the smokes
  (`smoke-packaged.ts`, and `smoke-update.ts`, which updates an installed test pack through its
  menu-bar item, `tray-ax.ts`, signed by throwaway identities, `test-identity.ts`, on a keychain of
  its own, `update-keychain.ts`; both on `packaged-app.ts`, which launches the .app and reads its
  processes), the dev supervisor (`dev.ts`) and `devkill.sh`.
- `apps/cli/scripts` — the page staged into the build (`stage-page.ts`) and `pnpm smoke`
  (`smoke.ts`), which boots that build through `dev-host/host.ts`.
- `scripts/e2e` — `pnpm e2e`: the flows (`flows.ts`) and what drives them in Chromium and
  writes `.evidence/` (`run.ts`).
- `env.ts` in `apps/cli/src`, `apps/desktop/src/shell`, `apps/desktop/scripts`, `apps/web/src/lib`,
  `apps/web/scripts`, `packages/agent-driver/src`, `packages/sandbox/src` and `scripts` — the only
  readers of `process.env`, one per runtime; `packages/test-support/src/env.ts` stubs it for tests.
- `apps/cli/src` — the `idlebiz` binary: `index.ts` and `program.ts` (citty; help and version on
  stdout, every failure on stderr), `commands/serve.ts` (loads main), `commands/tools.ts` (one
  verb per company tool, a client of the control plane), `commands/founder.ts` (the founder's
  verbs, a client of the page's contract through main's door file, `founder-io.ts`; the company's in
  `founder-company.ts`, the app's in `founder-app.ts`), `paths.ts` (the package's own files), and
  `dev-host/host.ts` (main as the shell runs it, for `pnpm dev:browser`, which asks it for the
  handoff the shell's window opens on, held to the shell's deadlines on main).
- `apps/cli/src/server` — main. `serve.ts` (boot on the shell's hello, the relay, quit),
  `app/save-claim.ts` (boot's claim on the save), `host.ts` (what main asks of the app that runs it,
  and every message of the relay's), `relay/` (its end of the stdio channel),
  `page/server.ts` (the window's page on loopback: the handoff and the guards;
  `page/session.ts` the sign-in and the founder's bearer; `page/founder-door.ts` the file that hands it
  to the founder's commands), `page/router.ts` (the page's contract implemented, its event
  stream fed by `lib/broadcast.ts`; `lib/answers.ts` words what does not return),
  `store/store.ts` (the store's one front: every command on the company, from a file per entity,
  `state.ts` holding the one company in memory and its writes),
  `store/load.ts` (reading packages and records off disk, and the load report naming each one
  skipped), `store/slugs.ts` (the free id a new package takes),
  `store/*-codec.ts` (one strict zod schema per package kind, which its encoder is typed against
  and its decoder parses; `company-codec.ts` owns the save format stamp),
  `paths.ts` (the on-disk save format, documented at the top), `scheduler.ts` (the idle loop,
  which alone keeps the Mac awake, through `app/keep-awake.ts`), `page/founder-actions.ts` (what the
  founder hands the team, filed and queued through the scheduler), `company/actions.ts` (a change
  everyone hears about), `company/room.ts` (the team room's only writer), `pulse.ts` (main's one
  clock on the outside world: each duty and how often it is due), `agents/` (runs: `runner-pool.ts` the `RunnerPool`, its runners, their
  rests and each task's turn, `session.ts` an ACP session under its sandbox and every permission ask
  it raises, `run-workspace.ts` the folders and env main readies a run, `ask-box.ts` its one ask
  of the founder), `control-plane.ts` (HTTP on a unix socket per run, which the agents' `idlebiz`
  command calls back into; `app/agent-launcher.ts` writes that command at boot),
  `tool-specs.ts` (every company tool, described once) and `tools/` (each bound to its
  implementation: `define.ts` the binding, the asks and the holds, then the team's, portfolio,
  Vercel, money and print tools), `refusal.ts`,
  `agents/sandbox.ts` (what of a run's sandbox is main's: the save, its keys' file, its ports, the
  refusals' wording, the boot check's verdict and the denials it logs),
  `agents/bundled-skills.ts` (IdleBiz's skills, and how main lays them out for both runners), `agents/claude-user-settings.ts`
  (what of the founder's claude settings a run still carries: its sign-in and model),
  `company/activity.ts` (the one publisher), `company/events.ts` (the event feed: what happened that wakes the lead, and the failed-deploy watch), `company/library.ts` (the company library: what main reads of it, and the founder's notes), `company/memory.ts` (what an employee wrote down for themselves), `lib/plain-files.ts` (how main reads folders runs write, safely), `prompts/` (what employees are told), `lib/fs.ts`
  (every write, atomic and behind the reset gate), `lib/vendor-call.ts` (how a call to
  Stripe, Whop, Printful or Resend failed, sorted once), `stripe-projects/cli.ts` (Stripe's CLI, run
  one call at a time in a home of its own), `stripe-projects/resources.ts` (what main makes through it
  and the keys it reads back), `stripe-projects/connect.ts` (an account connected, from the
  founder's approval to its key kept), `stripe-projects/connected.ts` (when each was),
  `vercel/product-project.ts` (each product's Vercel project and its token), `lib/kill-group.ts`
  (a child and all it started, killed), `vercel/api.ts` (what every Vercel call
  shares), `stripe/api.ts` (every call to Stripe, its address, version and timeout kept there), `stripe/key.ts` (the Stripe key that
  charges and reads revenue),
  `vercel/deploy.ts` (the Vercel API calls the `deploy` tool makes), `vercel/domains.ts` (Vercel's registrar
  read `find_domain` makes, and the call `attach_domain` makes),
  `vercel/env.ts` (the Vercel call `set_env` makes, and the values a deploy may not ship),
  `vercel/env-name.ts` (what set_env may name),
  `stripe/links.ts` (the Stripe calls `create_payment_link` and `sell_print` make, and the
  switch-off of one), `stripe/retired-links.ts` (a retired product's links switched off, tried again
  until they are), `stripe/reset-links.ts` (every live link switched off before
  a reset deletes the save), `stripe/link-record.ts` (a payment link as the save keeps
  it: a `create_payment_link` link on its own, a listing's inside the listing),
  `stripe/switch-off.ts` (a link or a subscription stopped at whichever vendor sold it),
  `whop/api.ts` (every call to Whop, and its sandbox), `whop/key.ts` (the Whop key the founder
  enters and what it may do), `whop/offers.ts` (what `sell_on_whop` uploads, and an offer closed),
  `whop/lesson-files.ts` (the workspace files a buyer gets, read safely), `whop/sales.ts` (Whop's
  payments and memberships), `whop/offer-record.ts` (an offer as the save keeps it),
  `printful/api.ts` (Printful's API: its catalog, and pricing a print),
  `printful/orders.ts` (Printful's order calls), `stripe/checkouts.ts` (the read of Stripe's
  checkout sessions and a payment's charges), `orders/intake.ts` (each paid checkout on the
  company's links kept as an order, and each link sale's delivery carded), `orders/whop-intake.ts` (each Whop sale kept as one), `orders/pump.ts` (each
  kept print order to Printful), `orders/card.ts` (the founder's order cards: raised, worded and settled),
  `printful/token.ts` (the Printful token the founder enters and the one store it sells
  through, kept as one credential), `neon/neon.ts` (the database
  `create_database` makes), `mail/contacts.ts` (the contact book main keeps from
  mail and orders), `mail/email.ts` (the company's Resend setup, `send_email`'s send
  and the inbox read on the pulse), `printful/listing.ts` (what `sell_print` checks before it
  lists), `vault/` (IdleBiz's keys: the Keychain's through the shell, or a development launch's file;
  `vault/refuse-held-key.ts` refuses words that hold one), `company/connections.ts` (what IdleBiz holds that answers an ask), `company/metrics.ts` (`company/revenue.ts` counts, `company/whop-revenue.ts` reads Whop's), `app/tray.ts`, `app/login-item.ts` (open at login), `app/updates.ts`
  (when the founder hears of an update, and its install asked of the shell).
- `apps/cli/resources` — what main reads beside its bundle: IdleBiz's skills (`skills/`).
- `apps/web` — the landing page, its trust pages and their Markdown for agents; it holds no
  secret and the app calls none of it. `next.config.ts` turns on `cacheComponents` and
  `partialPrefetching`: every page prerenders static, so a link prefetches its whole shell.
  Its og:video (`public/og/og.mp4` and its poster) is recorded by `pnpm -F @repo/web og:video`
  (`scripts/og-video.ts`), never by a build: a canvas scene of the office from the desktop app's
  own files (office-design.json, the employee sheets, px-kit, the wordmark), filling the frame
  under a slow camera drift, with the HUD's revenue plate counting up in the top left and the
  logo and its line in the bottom right, stepped on a fixed clock, screenshotted in Playwright's
  Chromium and encoded by ffmpeg.
- `packages/domain` — zod only, importing no other package of the repo's: `domain.ts` (the
  company, its people, products and tasks), `runners.ts` (the runners' ids and the names the
  founder knows them by), `bets.ts` (the bets, their judge and the allocator),
  `activity.ts` (the event grammar), `digest.ts`, `hire.ts`, `integrations.ts`, `company-events.ts` (the event feed's rules), `library.ts` (the library's paths, its notes and the plan's progress), `hold-rules.ts`
  (every rule that holds a call, and what its card says; data only,
  for the page), `format.ts` (money's formatting), `errors.ts`, `json.ts`, `character-frame.ts`
  (a sheet's frames: the box, the walk and sit strips, the origin and soles) and
  `character-seed.ts` (which sheet a sprite seed wears, which the save keeps, and the founder's
  looks).
- `packages/contract` — the page's API: the oRPC contract (`contract.ts`, one file per domain),
  its routes (`routes.ts`), the page's content security policy (`page-policy.ts`), which main
  stamps on the page and the dev server writes into it, and the schemas of its event stream
  (`events.ts`), and what holds each client to all of it (`surface-parity.ts`).
- `packages/agent-driver` — spawns the `claude` / `codex` ACP adapters (a turn over
  claude-agent-acp or codex-acp, the runners' registry), normalizes events and tool asks, prices
  usage, and classes failures (auth, access denied, usage limit, overload, context, other) with
  when a usage limit said it lifts; what each costs the runner (a sign-out, a rest) is the
  server's `heed`. Over domain, never imported by the page. Source-only, no build step.
- `packages/sandbox` — the Seatbelt sandbox a run starts under: `profile.ts` the profile and
  its command, `machine.ts` this machine's paths for it (the founder's logins, each runner's
  home, PATH and the shims on it), `check.ts` the canary probe boot runs, `denials.ts` a run's
  denies read back from the system log. Over domain, never imported by the page, and knows
  nothing of main: main hands it the save, its keys' file and its ports. Source-only.
- `packages/px-kit` — the pixel-UI design system as one stylesheet (palette, `@theme` tokens,
  VG5000, every `.px-*` class), imported by both apps after Tailwind.
