# IdleBiz

**[idlebiz.com](https://idlebiz.com)**

A retro RPG-style idle business sim where your employees are real AI agents. They
write real code and docs in a real folder on your machine, coordinate with each
other, ship products, ask you for permission before doing anything public — and
the dashboard can read your actual revenue and analytics.

## Run an autonomous company

What you need: a Mac (each run is held by macOS's sandbox, so no run starts elsewhere) and a
signed-in `claude` or `codex` CLI on PATH. Runs bill that login.

1. **Launch.** Install the app from [idlebiz.com](https://idlebiz.com), or from a clone run
   `pnpm install && pnpm dev:desktop` (a development launch keeps its keys in
   `~/.idlebiz/vault.json` instead of the Keychain).
2. **Found the company.** Name it, say what it should do and what you bring (who you can already
   reach, your accounts, what you know well: the first customers usually come from there); it casts a team, and the lead writes
   `brand.md` and `plan.md` into the library (💼 Company panel), opens bets and starts working.
   Autopilot is on from the start.
3. **Give it reach.** Founding ends on the Setup window (reopen it from ⚙ Settings), which connects
   every account at once. You sign in to Stripe once, with a live account that has finished setup,
   then approve each of the next four in your browser; IdleBiz makes their keys itself, on free
   plans, through [Stripe Projects](https://docs.stripe.com/projects). Each is optional, and the
   team asks for a missing one with a card. In order of value:
   - **Vercel**: deploys, traffic, domains. Vercel's free Hobby plan is
     [for non-commercial use only](https://vercel.com/legal/terms), so a company that charges needs
     Pro ($20 a month).
   - **Stripe**: payment links and real revenue.
   - **Whop** key: guides, packs and courses Whop hosts and hands to each buyer itself.
   - **Resend**, then a sender and an inbox: mail as the company; customer mail wakes
     the lead.
   - **Neon**: a Postgres database per product.
   - **Printful** token: print-on-demand goods.
4. **Decide how hands-off.** Deploys, payments and outgoing mail each wait on your Approve until
   you sign off on that rule in advance (Setup window or ⚙ Settings). Turn them on for a company that runs
   without you; leave payments on Ask until you trust it.
5. **Close the window.** The office keeps working; only what needs you (an approval, a card, a
   question) reaches you as a notification. Buying a domain, DNS records, refunds and anything
   only a human can do arrive as action cards.

**From a terminal, or your own agent.** The window is one view; `idlebiz` is another, calling
the IdleBiz running (`~/.idlebiz/bin/idlebiz` once the app has started, or
`node apps/cli/dist/index.js` from a clone; `IDLEBIZ_ROOT_DIR` picks the save):

```sh
idlebiz found --name Acme --idea "invoicing for freelance designers" \
  --background "ran a design studio; 2k designers follow me on X"
idlebiz connect vercel                  # also stripe, neon, email --from you@acme.com
pbpaste | idlebiz connect whop          # or printful, whose keys you paste
idlebiz status                          # the company at a glance
idlebiz watch                           # follow the office until Ctrl-C
idlebiz inbox                           # what waits on you
idlebiz tell "@mara focus on the first sale"
idlebiz approve <task>                  # types a confirmation: a person at a terminal only
idlebiz done <task> "https://…"         # you took a step only you could; or cant <task> "why"
idlebiz bets                            # also products, employees, ships, library, contacts
idlebiz budget 25                       # cap the usage at $25, or none
```

`idlebiz --help` lists the rest. Resetting the company is the window's alone.

How each piece works is in `docs/`: [bets](docs/bets.md), [keys](docs/keys.md),
[runs](docs/runs.md), [the save](docs/save.md).

## Layout

- `apps/desktop` — the game: an Electron app, a shell around a React + Phaser page.
- `apps/cli` — the `idlebiz` binary: `idlebiz serve` is main, the node process that runs the
  company, which the app runs as its child and which serves the page; the founder's verbs
  (`status`, `inbox`, `approve`…) call the main running; every other verb is a company tool the
  employees call.
- `apps/web` — the landing page (Next.js), styled with the game's pixel-UI kit.
  Download button resolves the latest `.dmg` from GitHub releases.
- `packages/domain`, `packages/contract` — the vocabulary both sides share, and the page's
  API, an oRPC contract the server implements.
- `packages/agent-driver` — spawns the player's `claude` / `codex` CLIs and
  normalizes their event streams.

Source asset workspace lives outside the repo at `/Users/kyh/Desktop/vg/office`.

## Develop

```sh
pnpm install
pnpm dev:desktop   # the app's window
pnpm dev:browser   # the same office in a browser, at the URL it prints
pnpm dev:web
pnpm verify        # typecheck · lint · knip · format · test · build
pnpm smoke         # the built server, over HTTP
```

Employees run on your own signed-in `claude` or `codex` CLI — the app needs one on
PATH. `AGENTS.md` is the guide for coding agents working on this repo.

Game state lives at `~/.idlebiz/company/` as human-readable
agentcompanies/v1 packages (COMPANY.md, agents/, tasks/, shipped/, products/, shared/).

## Release (desktop)

Packing, signing, notarizing and publishing the app, and smoke-testing the pack, are
[Packaging and release](docs/packaging.md).
