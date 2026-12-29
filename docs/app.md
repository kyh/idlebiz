# The app

Paths are short, as in [AGENTS.md](../AGENTS.md), which holds the decisions.

## The page, the shell and main

The page reaches main over its contract and the runs reach it over the control plane: two doors,
never one. The page's carries the founder's session cookie and answers on the page's own port,
which the sandbox closes to every run; the control plane's is a unix socket main opens for each run,
which only that run's sandbox reaches, and what it does is the run's.

- **The page's API.** `packages/contract` declares every procedure the page calls of main (oRPC, one
  file per domain, `<domain>-contract.ts`, whose zod schemas are the inputs' types), and
  `server/page/router.ts` implements it, so a procedure missing or mistyped fails to compile. The
  page calls `api.<domain>.<procedure>()` (`renderer/api.ts`, one client for the page) on its own
  origin: under `/rpc`, behind the session cookie and same-origin guards ("The window", below). One
  middleware words every answer that does not return (`server/lib/answers.ts`): a `RefusalError` is
  the store's bare sentence, which the page shows; text over a field's limit says the limit;
  anything else is a fault, answered with its message and reported to main's log.
- **Main's events** are the contract's `events` stream, each a `PageEvent` whose zod schema
  `@repo/contract/events` declares: `server/lib/broadcast.ts` parses each as it publishes it, and
  logs and drops one that fails, which would otherwise end every page's stream at the contract's
  own check. The page hears them through `listen()` (`renderer/page-events.ts`), which reopens a
  stream that drops a second later and, once it is open, asks main for everything again, since
  what main sent meanwhile is lost: open first, so main hears the page before it answers. The
  office takes who is in and what they do from events alone, so it is then told to set itself
  right by the roster and the tasks read again (`resynced`; `game/office-resync.ts` decides who
  comes in, who leaves and who is set), once every event the new stream brought meanwhile is
  applied to those answers: the office acts on an event as it is heard, the answers only once its
  patch lands, and a resync between the two would undo it. The first stream opens beside the
  window's first reads and asks for none of them again, so a boot asks main once for each answer:
  a change main makes between serving one and hearing the page waits for the next event that
  moves it, a window of milliseconds that is accepted.
- **The window** is main's own page, served on loopback (`server/page/server.ts`). The shell asks
  main for a `handoff` each time it makes the window, waiting ten seconds, and opens it there: a
  one-time link, spent at its first use and dead unspent after five minutes, whose answer sets the
  page's session cookie (HttpOnly, SameSite=Strict, a secret minted per boot) and drops the nonce
  from the address (`server/page/session.ts`). The founder's approve button is on that port, so the
  sandbox closes it to every run ([A run's sandbox](sandbox.md#a-runs-sandbox)); main answers only a request
  naming 127.0.0.1 or localhost at its own port, since any other name is a page that rebound its own
  onto loopback; its calls and events need the session and the page's own origin (`Sec-Fetch-Site`,
  else `Origin`), since another loopback port is the same site and carries the cookie; and the
  page's content security policy is main's (`@repo/contract/page-policy`). The window has no
  preload, so the page holds nothing of the shell's: it runs sandboxed, with context isolation and
  no node, and reaches the shell only through main. The `no-alert` lint keeps the renderer off
  `alert` and `confirm`, which would block the window. The window is pinned to main's origin,
  compared by its parts (`shell/navigation.ts`): a link to any other web page opens in the browser,
  once a second at most, anything else is refused, `window.open` makes no second window, no page
  gets a webview or a download, and every device permission is refused (`shell/window.ts`).
  Closing it hides it and the
  dock icon: the office keeps working in the menu bar, and Open brings the same page back, or makes
  it on a fresh handoff when a launch at login never did. Each boot binds a port of its own, so
  nothing of the page is kept between boots (`no-store`), and the page keeps nothing in the
  browser's storage.
- **The founder's commands** are a second client of the same contract: what waits on the founder,
  accounts and the founding (`commands/founder.ts`: `status`, `inbox`, `approve`, `deny`, `answer`,
  `done`, `cant`, `retry`, `connect`, `disconnect`, `autopilot`, `tell`, `watch`, `found`), the
  company (`commands/founder-company.ts`: `bets`, `end-bet`, `products`, `new-product`,
  `retire-product`, `ships`, `budget`, `employees`, `direct`, `team-size`, `standing-sign-off`,
  `chat`, `library`, `note`, `contacts`) and the app (`commands/founder-app.ts`: `login`, `cancel`,
  `open-at-login`, `update`). `commands/surface-parity.test.ts` fails on a procedure of the contract
  none of them calls, unless it says why, and the renderer's own does the same for the window. So
  the window is one view of main among others, and the founder's own agent can run the company from
  a terminal. Main writes `<root>/founder-door.json` once its page serves (mode
  600: the page's origin, main's pid and a bearer minted per boot, `server/page/founder-door.ts`) and
  takes it away as it quits; a command reads it from `IDLEBIZ_ROOT_DIR`'s save, else
  `~/.idlebiz`, and calls `/rpc` with `Authorization: Bearer`. Main takes that bearer only from a
  request no browser stamped (no `Origin`, no `Sec-Fetch-Site`), so a page that learned it cannot
  spend it, and the door file is host-only, which no run reads, on a port no run reaches
  ([A run's sandbox](sandbox.md#a-runs-sandbox)). `connect` prints the page to approve an account on; a Whop
  or Printful key is pasted at a hidden prompt or piped in, never an argument a shell's history keeps. `approve` asks the person at a terminal to type `approve` and
  refuses without one, since an agent's shell has none: a tripwire, not a boundary, so the
  window's Approve stays where a sign-off is read; `deny` needs no terminal. Turning a standing
  sign-off on and `retire-product` ask the same way. What an employee wrote is printed without its
  control characters, and a held command with them named, as its card shows it. `update --install`
  takes a lost connection for success, since the update stops main, often before it answers. An installed
  IdleBiz's command is the launcher it writes at each boot, `~/.idlebiz/bin/idlebiz`. `commands/founder.cycle.test.ts` runs a whole loop through
  them on Linux, with a scripted employee in place of a run: connect mail, `tell` the lead, the
  lead's mail held, `approve` refused without a terminal and typed at one, the mail sent.
- **The relay.** The shell starts main on node (`shell/main-process.ts`): `node
  <server>/dist/index.js serve`, where `<server>` is `Contents/Resources/server` in the .app and
  `apps/cli` in a checkout (`shell/runtime.ts`). It reaches no part of the page's API: it talks to
  main over main's stdio (JSON-RPC 2.0, one message a line, requests both ways: `server/relay/rpc.ts`,
  which the shell runs too, as `idlebiz/relay`), and main's stdout carries the protocol alone:
  anything else main or a library writes there is moved to stderr. Main asks the shell for what only
  a native app does (`server/host.ts`): a message box, the clipboard, Finder and the browser, the
  menu-bar icon (main decides it, `server/app/tray.ts`; the shell draws it, `shell/tray.ts`), a
  notification, the login item, the Mac kept awake, a relaunch, and an update checked or installed.
  The shell says hello first, with what only it knows: whether it is the packaged app, the dev
  server's address in dev, whether the login item launched it, the vault's keys; main
  finds its own files beside itself (the skills in `resources/`, which it lays out for runs at each boot, the built page in `dist/page`).
  Every method is named once, with its zod schemas (`RELAY_METHODS` in `server/host.ts`), and the
  shell bundles them from `idlebiz/host` (`shell/host.ts`), so the two ends cannot disagree on a
  shape without failing to compile. Both ends refuse a field they do not know. A line from main the
  shell cannot read is logged as an error, as every line of the shell's is ("Main's log" below),
  and under `pnpm dev:desktop` shown in a box too, once a method: main waits on no answer, so would
  never hear of it.
- **Main's env.** The shell starts main on its own env less what node loads before main runs,
  every `NODE_*` and `OPENSSL_*` (`mainEnv`, `shell/runtime.ts`; the dev host drops the
  same, `mainEnv`). A development shell's env is its terminal's, and main keeps the rest of it. A
  packaged launch's is launchd's, which `launchctl setenv` from any process of the founder's sets
  for every app opened after it. So the packaged shell gives main the account's HOME, SHELL, USER
  and LOGNAME (the user database), macOS's TMPDIR (`getconf DARWIN_USER_TEMP_DIR`) and the system
  PATH, and drops what only launchd could have set there: the save (`IDLEBIZ_ROOT_DIR`: the
  packaged app takes it from its `--root=` argument alone, which launchd cannot set, or a test
  pack from the save `package.ts` baked into it), a
  developer's switches (`CLAUDE_BIN`, `CODEX_BIN`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`,
  `IDLEBIZ_COUNT_TEST_MONEY`, `IDLEBIZ_WHOP_SANDBOX`, `IDLEBIZ_STAND_IN`), a runner's model address (a `*_BASE_URL`
  under a runner's prefix: the founder's own route is claude's settings `env` or codex's
  `config.toml`), a CA to trust under the names tools share (`SSL_CERT_*`, `*CA_BUNDLE*`,
  `*CA_CERT*`; each tool's own trust switches and registries still pass, [What stays
  open](sandbox.md#what-stays-open)), `TMP` and `TEMP`. Every `homedir()` and `tmpdir()` of main's
  reads these, its sandbox's and its save's among them, and the runs inherit them. When the system
  cannot say who the founder is the app does not start, and a packaged main whose HOME or SHELL
  is not the account's refuses to boot (`identityRefusal`, `server/lib/founder-env.ts`).
- **Main's lifetime.** Main boots on the hello; one that fails says where the log is, in a box, and
  the app quits, as does one not booted within a minute, killed with its process group first, since
  its quit would wait the stuck boot out. A quit asks main to stop its runs (`quit`) and waits up to
  45 seconds for the answer, then closes main's stdin, its lifeline, so a shell that crashed or was
  killed ends main too, after its runs; a main still there five seconds later is killed with its
  process group. Main leads a group of its own, so a Ctrl-C under `pnpm dev:desktop` reaches the shell
  alone, which stops main once. There is no restart: main owns the save, and a second main under one
  that has not let go would be refused it (`server/app/save-claim.ts`).
- **Awake and at login.** The scheduler alone keeps the Mac out of idle sleep, and only while a
  run is in flight (`keepAwake`, `server/app/keep-awake.ts`: a user-initiated activity the shell
  holds, `shell/keep-awake.ts`, never past a closed lid). Settings can open IdleBiz at login
  (`server/app/login-item.ts`): the macOS login item (`SMAppService`, which Electron's
  `setLoginItemSettings` calls, `shell/login-item.ts`) is its only record, only a packaged app
  registers one, and a
  launch at login starts in the menu bar.
- **With the window closed.** The menu-bar icon carries what waits on the founder: its title
  counts it, and its menu lists the first five waiting items (`server/app/tray.ts`). A click on one
  tells main `inbox` as the shell shows the window, and the page asks `app.takeOpening` and opens
  its Inbox (`server/app/inbox-opening.ts`): on boot, each time the window comes back (as it asks for
  the digest), and on the `opening` event main sends then, since a window already in front gets
  no focus. What needs the founder is a notification: `alertOf`
  (`server/app/founder-alerts.ts`) names every activity kind, so a kind added fails to compile until
  it says whether it alerts, and alerts that land within three seconds post as one. An ask, once its
  run ends on it and the Inbox shows it, an open order card, a spent budget, a bet won or killed and a task given up on alert; an approval
  a standing sign-off answers does not, since #team says it was. Signing off is the window's: a
  notification carries no button that answers an ask.
- **Updates.** The packaged app updates itself through electron-updater (`shell/updater.ts`) from
  the feed its `Contents/Resources/app-update.yml` names, which electron-builder writes into a
  release alone: the latest GitHub release's `latest-mac.yml`, whose zip Squirrel.Mac installs only
  when it is signed by the identity the installed app is. A build packed with no feed takes no
  updates. Main decides when the founder hears of
  one (`server/app/updates.ts`): it asks the shell (`host.checkUpdate`) at boot and every six hours,
  notifies once a version each launch, and offers it in Settings and as a menu-bar item, which both
  install through main (the shell tells main `update` on the item's click), so both show one
  status, which reaches the page as main's `update` event each time it moves. A check that fails
  keeps a release already on offer. An install (`host.installUpdate`)
  downloads the release, which electron-updater checks against the feed's SHA-512 and Squirrel.Mac
  against the app's signature, while the office keeps working; then the shell stops main as Quit
  does, and Squirrel's ShipIt installs the release over the app and starts it again, with no
  arguments. A download that
  fails leaves main running and has it ask the feed again, which may offer a newer release or none;
  an install that fails says so in a box and starts the app again on the version it has. `pnpm
  check:mac` holds an install end to end, from the menu-bar item to the relaunch on the same
  save (`pnpm smoke:update`, [Packaging and release](packaging.md)).
- **Main's log.** Main's console is its stderr, which the shell appends, stamped, to `main.log`
  (`shell/main-log.ts`; the account's `~/Library/Logs/IdleBiz/`, never under a HOME from
  launchd; dev: `logs/` in the `IdleBiz (dev)` data folder, or in `roots/<id>/` beneath it for an
  isolated `IDLEBIZ_ROOT_DIR`), never under the save root, which a reset deletes;
  `server/lib/log.ts` sends uncaught errors there too. The shell's own lines go there too, since a
  Finder launch's stderr goes nowhere, each tagged `[shell]` (`shell/shell-log.ts`), and on stderr
  for a terminal launch. Runs read the file, so a line names a page by its origin alone. A
  catch that carries on past an unexpected error calls `report` (`server/lib/report.ts`); a boot
  that throws says where the log is and exits. The page's own faults land there too, as
  `[page:<where>]`, since a release build's window has no console: a crash the window shows, what
  nothing caught, an event it could not apply and an office that could not boot, each sent through
  `app.fault` (`renderer/report-fault.ts`), five a minute at most, as its message and stack alone,
  clipped, never what a call was asked. No answer of main's is sent, a refusal being no fault and
  main logging its own as it answers, nor a stream that dropped, as main went away.

## What the siblings share

The shell is copied between this repo and two siblings, never shared, and a fix in one is ported
to the others by hand ([The repo](../AGENTS.md#the-repo) says why):

- **kyh/inteligir** and **kyh/init** share the origin pin (`src/main/navigation.ts` and
  `window.ts` there, `shell/navigation.ts` and `shell/window.ts` here) and the Electron toolchain
  (electron-vite, electron-builder, electron-updater): each of theirs is one window over a deployed
  web app, with no server to supervise, log or find.

A port minds where the copies part:

- This repo's window has no preload and no bridge, since the page reaches the shell only through
  main; the siblings' expose one to their own origin alone.
- This repo's `shell/runtime.ts` gives a packaged main the account's identity and the save
  `--root=` names (`mainEnv`, "Main's env" above), which no sibling has, since neither starts a
  server.
- inteligir's origin pin allows `about:srcdoc` and this one refuses it, on purpose: the office
  draws no frame.

## The renderer's state

Main's answers live in one tanstack-query cache (`renderer/state/queries.ts`, keyed by
`@orpc/tanstack-query`'s `orpc`), where nothing goes stale on its own. The store
(`renderer/state/store.ts`) applies each patch `renderer/state/activity-reducer.ts` makes of an
event as cancelQueries, setQueryData, then invalidateQueries. `useSubmission` is built on React's
`useActionState`: the control is busy while main works and a refusal lands beside it as a
`<Failure>`. The office scene reads the cache through `read` and `watch` in `queries.ts`, and a
founding reads the company, its team and their work again before the scene restarts
(`companyFounded`). The scene boots on the window's own reads, so it fails with them when the
window shows main unreachable, and restarts once main answers, by a Retry or a resync
(`bootShown`, which Page calls with each change of what the window shows).

## The budget

The tray and HUD label it `usage` (`usageLabel` in `@repo/domain/format`), never spend; the Budget
panel, the digest, onboarding and the HUD's tooltip say it is at API prices. A turn cut off before
its agent answers (the watchdog, Stop, a quit, a crash) still bills what its usage updates
reported, as uncached input (`usageMeter` in `@repo/agent-driver/acp-usage`).
