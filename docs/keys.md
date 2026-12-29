# Keys and what spends them

Paths are short, as in [AGENTS.md](../AGENTS.md), which holds the decisions.

**The vault.** IdleBiz's keys are its own: main reads each where it uses it (`getSecret` in
`server/vault/vault.ts`) and exports none into any env, so no employee ever holds one. A key is
named only by its constant in `server/vault/names.ts`, or by a set_env value's `ENV/` name, so a
misspelt name fails typecheck rather than reading as no key.

- The installed app keeps each key as a generic-password item in the login keychain: service
  "IdleBiz", account the key's name (`apps/desktop/src/shell/vault.ts`), so the founder finds them in
  Keychain Access. The shell reads every item at hello and hands them to main as `vault`, naming any
  the Keychain would not give; main keeps a copy it reads synchronously and asks the shell to keep
  each change (`host.vaultSet`, `host.vaultDelete`) before it holds it. Main never reaches the
  Keychain. The app reads its own items with no prompt, being the signed app that made them; any
  other program, a run's `security` among them, gets a prompt the founder answers, never the key.
- Every key comes in through the Setup window: Stripe's, Resend's, each product's Vercel token and
  its database URL are made through Stripe Projects (below), Whop's and Printful's are pasted. The
  Budget panel takes none. One the Keychain would not give reads as
  absent but held (`hasSecret`), so nothing that needs it acts as keyless; boot names it in
  Settings: connect or enter it again. A reset deletes every item (`clearVault`).
- Dev (any unpackaged launch) keeps its keys in `<root>/vault.json`, plain text, seeded
  with a note on first boot and read on every call, so a key pasted there is used at once: a
  development shell is ad-hoc signed, so the real Keychain would ask again after every rebuild and
  stall automation. It never touches the Keychain, so the installed app's keys never reach a dev
  launch. A `vault.json` that fails to parse is listed in Settings and never rewritten
  (`readJsonFileForUpdate` in `server/lib/fs.ts`). The sandbox keeps it from every run.
- Those keys never reach a run by the founder's hand either: no run reaches the pasteboard a key is
  pasted through ([A run's sandbox](sandbox.md#a-runs-sandbox); a clipboard manager's history on disk is read
  as any file is, [What stays open](sandbox.md#what-stays-open)), and an action's reply, a question's
  answer, a room message and an order card's note holding one are refused (`refuseHeldKey` in
  `server/vault/refuse-held-key.ts`; an order card's also refuses anything shaped like a Stripe key), and
  so is `set_env` given one. Both also refuse any Stripe secret key (`sk_`, `holdsStripeSecretKey`),
  IdleBiz's or not: it charges, refunds and pays out on the whole account with no sign-off, so a
  Stripe key the team asks for is a restricted one. What a restricted key was granted no API reads,
  so an `rk_` passes on the founder's word.

**Setup after founding.** The founding ends on the Setup window (`renderer/ui/setup-modal.tsx`,
reopened from Settings, the Budget panel or a connect card), which connects every account the
company needs to run without the founder in one place: Vercel, Stripe, Resend and Neon with a
button each, Whop and Printful with a pasted key, and the standing sign-offs. Each is skippable,
since a missing one only parks the work that needs it behind a card; the window counts the four
that make the company autonomous and says what it can't do yet (`setupProgress`).

**Stripe Projects.** Main makes its Vercel, Neon, Resend and Stripe keys through Stripe's CLI
(`@stripe/cli` and its `projects` plugin, `server/stripe-projects/`), under one Stripe project
named `idlebiz`. It needs a live Stripe account that has finished setup, whatever is connected.

- Connecting an account (`connect.ts`) downloads the plugin on first use, signs in to Stripe if
  need be, then links the provider. Stripe answers each with a page the founder approves; main
  opens it once in their browser and the window shows it with Stripe's code, while main asks
  again every 3 seconds for up to 10 minutes. One account connects at a time. Main sends each move
  to the page as its `connections` event.
- A link that waits on the founder is watched through `status`, never asked for again, since each
  `link` makes another request. Stripe and Resend end with a key kept in the vault, tried first;
  Vercel and Neon with a mark of when (`connected.ts`), their keys being made a product at a time.
- `resources.ts` looks for a resource before it adds one: the CLI answers a name it holds by making a
  second, so a lost answer would leave two. A free plan is added only once Stripe says one is
  needed, and no other plan is ever named (`FREE_PLANS`). What the free plan does to a Vercel team
  that already pays is unverified.
- The CLI runs in a home of its own, `<root>/stripe/home`, so its login is a file there rather than a
  Keychain item any program could read through `security`, and never the founder's own `stripe`
  login. That login can make and read every key, so no run reads `<root>/stripe` (the sandbox's
  `hostOnly`). It asks for the Keychain all the same, which in a strange home has macOS show
  "Keychain Not Found", so it starts with `/usr/bin/security` denied (`withoutKeychainHelper` in
  `@repo/sandbox/profile`). The `.env` it writes keys to is deleted as main reads it.
- Calls go one at a time, each a process group killed with main; a reset stops them before it
  deletes the save. A reset leaves what was made at Stripe and the providers.

**Signed tools.** An outward step that needs a key is a signed tool main runs: `deploy`,
`attach_domain`, `create_payment_link`, `sell_on_whop`, `sell_print` and `send_email`. Each runs once the founder signs off on the action it
names, which is the approval's key (`requireSignOff` in `server/tools/define.ts`); a sign-off
belongs to the continuation task, is spent once and goes with the task. A sign-off pins an action,
not the tree a deploy ships, and runs on one product share its workspace, so a run carrying one
has that workspace to itself: the scheduler's `tick` starts it only once no other run is live
there, and starts nobody new there while it waits or runs. The agents are told the folder is
shared. No tool buys a domain or sells a subscription: those stay the founder's.

**A standing sign-off** is the founder's yes given in advance to every approval under one hold
rule (`deploy`, `payments` or `email`), switched in Settings or by `idlebiz standing-sign-off` and kept in the company's `company.md` as
`signsOffDeploy`, `signsOffPayments` and `signsOffEmail`. It answers through the founder's own door, so nothing
about a sign-off changes but who clicked: the call is still held, the task still blocks, and
`answerStanding` (`server/page/founder-actions.ts`) answers it with `resolveApproval` as the founder's
Approve would, so the grant, the continuation and its workspace to itself are the same. It runs
when a run ends blocked, when the founder switches a rule on (answering what already waits), and
at boot; each answer is posted to the room. No company tool sets it, and the save is outside what
a run writes, so no run grants itself one. Payments warns beside its switch: a run that reads
outside content (a page, `read_orders`' emails) can then open links on the founder's Stripe
account, or sell on their Whop one, with nobody looking. Adding a Whop key switches it off
(`askPaymentsAgain`), so a yes given for Stripe alone never covers Whop; replacing the key does not.

**A connection resumes the asks it answers**: at once for a task that waits (`resumeIntegrationAsks`),
and when a run ends blocked or at boot for one connected while its run went on
(`answerWaiting`, both in `server/page/founder-actions.ts`). An ask keeps what IdleBiz already held of
its integration when it was raised (`held`, saved as the task's `askHeld`: a short digest of the key,
or of when Vercel or Neon was connected), and only something new resumes it at a boot or a run's end
(`server/company/connections.ts`), so a key its vendor turned away waits for another, rather than bill a run that would ask again. Such
an ask keeps the key that was turned away, so one saved before the refusal lands is new.

**Vercel and `deploy`.** `deploy` uploads the product's folder through Vercel's API with the
token of the product's own project (`server/vercel/deploy.ts`), and Vercel builds it on its own machines. The
action signed is `deploy <product> to production on Vercel project <name>` (or
`on a new Vercel project named <product>` for a product with none yet).

- Each product has a Vercel project of its own, made by its first deploy once it is
  signed (`makeVercelProject` in `server/vercel/product-project.ts`) and named after it, with four
  more characters where another project has the name. Its token reaches that project alone, and is
  kept as `VERCEL/<product>`. An existing project of the founder's cannot be bound: Stripe Projects
  links none.
- Before the sign-off is asked, and before `set_env` sets anything, Vercel is asked whether it
  still takes the token (`takesToken`). For one it turns away main takes the token Stripe holds now,
  then has it replaced (`renewVercelToken`); only if neither serves does the founder get a Vercel
  card, rather than a sign-off spent on a call that would fail.
- The deploy never runs the Vercel CLI, which runs code a folder holds (`vercel.ts`, a `vercel`
  npx finds first, what a repo's config tells git to run) with the token in its env. Main only
  reads the files, a symlink as the path it holds (as the CLI uploads it), never what it names.
  Main names the project too, the bound one, so no file in the folder (`.vercel/project.json`, a `name` in vercel.json) picks which of the
  founder's projects is overwritten.
- Vercel's free Hobby plan is for non-commercial use only (its terms), so a product that charges
  needs Pro. The Setup window, the Vercel card and the run guide say so where Vercel is connected; nothing checks the plan or holds a deploy on it.
- Every deploy turns the project's Web Analytics on (`countVisitors`), since a users bet is judged
  on it and Vercel leaves it off in a new project. Vercel serves the analytics script only from a
  deploy made after that, so a new project whose files name the script is deployed twice in the one
  call. A page that never loads it counts nobody, so the deploy looks for the script's name in the
  files it read (`namesAnalyticsScript`): a hint, not proof, and the answer says so either way
  (`VisitorCount`). None of this fails a deploy, and the switch has a deadline of its own
  (`ANALYTICS_TIMEOUT_MS`), so a silent Vercel cannot spend the deploy's.
- A deploy Vercel refused shows on its product as "vercel refused".

**`set_env` and the deploy's key scan.** `set_env` sets a variable on the product's bound project,
sensitive, for production and preview (`server/vercel/env.ts`), unsigned, since a key the founder
handed back for that product has reached runs anyway: their reply sits in the task.

- It only creates a name set_env never set there, and replaces only one it did: the founder may
  add variables of their own at Vercel, and a sensitive one cannot be read back. Nothing
  is retried as a readable type.
- Main keeps each value Vercel took in the vault (`ENV/<product>/<project>/<NAME>`, per
  project, so one made anew starts with none; main's own
  copy never in the save, which runs read).
- A deploy refuses a folder any of whose uploaded files holds one, from any product, or any key
  IdleBiz itself holds (`heldKeys` in `server/vault/vault.ts`), naming the file and the variable or
  key, never the value: a key in source ships publicly. It reads the folder for that before it
  asks for the sign-off, and again over what it uploads. Only values of 8 characters or more are
  scanned. It is a tripwire, not a boundary: an encoded or split key passes, and nothing scans
  what the founder pushes by hand.
- Vercel's own names are refused as a name (`server/vercel/env-name.ts`). A name with a prefix a
  framework builds into the page (`NEXT_PUBLIC_`, `VITE_`…) is set, so a publishable key (`pk_`)
  stays out of the source, but never over a value shaped like a secret (`publicValueRefusal`:
  Stripe's `sk_`/`rk_`/`whsec_`, a private key block, GitHub, OpenAI, Anthropic, AWS, Resend and
  Slack keys), nor over one set_env keeps under a server-only name, or one holding or held in it
  (`serverOnlyValueIn`): the build inlines a public value where the file scan never looks. The
  deploy guard skips a public name's value (`unshippableEnvValues`), which the build ships anyway;
  that trusts the name, not the framework, so a prefix the product's framework does not read
  (`VITE_` in a Next.js app) leaves a value server-only and unguarded.
- A set_env call's title, its command line, is logged as `set_env` alone, judged on the whole
  title before the log cuts any title to one short line (`loggedToolName`, `scheduler.ts`): a
  command may put the value before the verb.

**Domains.** `find_domain` asks Vercel's registrar, with any product's token, whether each name
is free and what it costs (`server/vercel/domains.ts`), unsigned. No tool buys one: registering spends
the founder's money and names them as registrant, whose name, address and phone IdleBiz would
otherwise have to keep, so the team hands the founder an action card to buy it. `attach_domain`
then adds it to the product's bound project as a production domain, signed under the `deploy`
rule since it serves the product at a new public address, and answers the DNS record Vercel waits
on when it cannot verify the domain yet. Once verified, `productionHosts` lists it, so links and
bets count it as the product's.

**Neon and `create_database`.** Main makes one Neon database a product through Stripe Projects, named
`db-<product>` (`server/neon/neon.ts`), when a run
calls `create_database` on a product with a bound Vercel project. Its pooled connection URL goes
straight to that project as `DATABASE_URL` through `setEnv` and is kept as a set_env value, so no
run is ever told it and a deploy refuses a folder holding it, as for any server-only value
(see Vercel and `deploy` above). A product with a `DATABASE_URL` IdleBiz set, or whose database
another run is making, is refused a second. It is unsigned, as `set_env` is: it spends nothing on Neon's free plan and
puts nothing live. A retired product's database stays on the founder's Neon account.

**Stripe and `create_payment_link`.** `create_payment_link` prices in USD and makes a Stripe
payment link with the founder's own key (`server/stripe/links.ts`), tagging each payment for its
product and a named revenue bet on it, open or measuring, and the link alone with the `delivery`
its buyers are owed, which Stripe copies onto each checkout. It keeps each link it makes under
`links/`. The action signed is `payment link "<name>" at $<amount> every <period> on <product> for bet <slug>
delivering "<delivery>" then send buyers to <url> and email each buyer how to get it`: the delivery is what the founder owes each
buyer and the URL is where paying buyers land, so a changed one is signed anew.

- Each POST goes under an idempotency key of its fields, like `sell_print`'s, so a retry after a
  timeout gets back the link Stripe made rather than a second one nothing saved knows; Stripe
  replays a failure (a 500 too) for a day, so a key it answered with one moves on to the next
  (`idempotentPost`), as does a replayed link Stripe now lists as switched off (a reset, a
  retirement or the founder switched it off since). A replayed link Stripe won't look up counts
  as on and is read like any create's answer, since Stripe made it either way: recorded, or named
  to the agent as one that may stand, never as no link made.
- Before the sign-off it asks Stripe whether the key still reads payment links
  (`stripeAccess`'s `link`), so a key rolled, revoked or expired since it was saved leaves a Stripe
  card instead of spending a sign-off on a call that would fail; one Stripe turns away while making
  the link or a listing's (401/403) leaves the same card. A link is refused before the sign-off while the
  key cannot read checkout sessions (its `checkout`), since that read is how each buyer is found,
  and a subscription while it cannot read subscriptions, invoices and the customer portal (its
  `subscription`).
- Its optional `afterPaymentUrl`, where each buyer lands once they have paid, must be https with
  no login or port on one of the product's verified production domains (`productionHosts` in
  `server/vercel/projects.ts`, as `sell_print`'s files), and main adds
  `session_id={CHECKOUT_SESSION_ID}`, which Stripe fills (`after_completion[type]=redirect`).
- With no key it leaves the founder a Stripe card that opens the Setup window, which keeps the key
  Stripe Projects makes only once Stripe has taken it for reading and making a link (`server/stripe/key.ts`) and resumes the work that
  waited on it: every Stripe card is one `stripe` ask, a key to charge with or to count revenue
  with alike, and none resumes on a test-mode key, which counts no money unless a development
  launch sets `IDLEBIZ_COUNT_TEST_MONEY=1` (the packaged app drops it,
  [Main's env](app.md#the-page-the-shell-and-main)). Connecting again puts a new key over the saved one, never
  after removing it: a pulse between the two finds no key and hands each retiring link to the
  founder to switch off by hand.
- A restricted key needs Write on Payment Links, Prices and Products to charge, Read on Charges
  for the revenue read and for each paid print, whose payment the order pump reads before Printful
  is paid, Read on Checkout Sessions for the order pump, Write on Subscriptions and Customer portal and
  Read on Invoices to sell a subscription, and Write on
  Shipping Rates to sell a print, which `sell_print` checks with a read of all three
  (its `listing`) before it asks for the sign-off.
- Metrics reads revenue with the same key (`stripeCredential` in `server/company/metrics.ts`), since every
  payment link and so every tagged charge is on its account; with no key saved nothing reads
  revenue. A key Stripe turns away on that read stays saved and shows in the Setup window as
  refused, and one it takes but for a subscription's invoices shows as lacking Read on Invoices
  (`noteStripeRead` and `stripeKeyStatus` in `server/stripe/key.ts`, asked again on each
  pulse) until a read Stripe takes, or Stripe is connected again. That may bring the same key: a
  restricted key's grants are edited in place, so saving one drops the read kept of it
  (`forgetStripeRead`) and the pulse it starts asks Stripe again.
- Stripe's, Whop's, Printful's and Resend's calls run through `answering`
  (`server/lib/vendor-call.ts`), all but the inbox read (the pulse reports it), the
  revenue read (`company/metrics.ts`, which settles each read apart) and the Printful token's check: it
  sorts how a call failed and reports an answer its schema refuses once, under the call's name,
  and each caller folds that into its own result.

**Whop and `sell_on_whop`.** A Whop account key (`WHOP_API_KEY`) is saved once Whop says which
account it is for and what it may do there (`server/whop/key.ts`, `WHOP_PERMISSIONS`); one short of
a permission leaves a card naming what it lacks. It is checked again before each sign-off, as Whop
edits a key's permissions in place.

- The action signed names the price, period, product, bet, sales text, affiliates' share and each
  file with its whole sha256 (`server/tools/whop.ts`), so a file changed after the sign-off asks
  again. It goes under the `payments` rule. A lesson file is a plain file of the workspace, never a
  link, at most 100 MB, and none that holds one of IdleBiz's keys (`server/whop/lesson-files.ts`).
- The upload (`sellOnWhop` in `server/whop/offers.ts`) makes the product hidden, fills its course,
  and makes the price last, with none in stock. Only once the save holds the offer is it put on sale
  (`openWhopOffer`), so neither a lost answer nor a failed save leaves something selling that
  IdleBiz does not know of. One that fails partway is taken down, and what Whop would not delete is
  named to the run. One Whop would not open is closed again, and one a quit left kept but unopened
  is opened when the team asks for it again (`opened` on its record),
  unless the founder changed it at Whop since.
- An offer keeps the account it is on. A key for another account is refused while the company has
  one, since it could neither read its sales nor stop it, and one uploading while the key changes
  is never opened.
- Each write is sent again when Whop does not answer; one that makes something carries an
  idempotency key.
- Affiliates are off unless the call names a share: Whop's own default is 30%.
- `IDLEBIZ_WHOP_SANDBOX=1` turns every call to Whop's sandbox. An offer remembers which it was made
  in, is read only there, and waits for a launch that talks to it before it is switched off.

**Printful and `sell_print`.** `sell_print` lists a Printful print-on-demand item
(`server/printful/listing.ts`). Agents find variant ids, placements and techniques with
`printful_catalog` (`printfulCatalog` in `server/printful/api.ts`), which main reads with the token
(v2 serves the catalog only to a signed-in caller). The action signed is `sell "<name>" (variants
<ids>) printing <placement> (<technique>) <file URL> sha256:<digest> at $<price> via Printful on
<product> for bet <slug>`, the file's whole digest, so a design deployed over the URL is signed
for anew.

- Its print files must be images the product's own verified production domains serve now, each
  read whole and hashed (`readPrintFile`). Printful's estimate prices each variant with them at
  the listing's price (California taxes that, not Printful's own) to Los Angeles, Seattle, Denver
  (Colorado adds a retail delivery fee), Alaska and Hawaii (`server/printful/api.ts`, polled every 3s
  and backing off on a 429), and a price below the floor is refused before the founder is asked
  (`priceFloorCents`: the dearest estimate plus Stripe's 4.4% + 30¢ at its dearest, less the
  shipping the buyer pays), as is a Stripe key that cannot read shipping rates, checkout sessions
  or charges.
- Signed, it makes a Stripe price, a fixed shipping rate at Printful's dearest shipping and a
  card-only payment link collecting US addresses only, a dropdown for the variant when there are
  several, tagged like `create_payment_link`'s and with `metadata[listing]`, each POST under an
  idempotency key of its fields (`stripeShippedLink` in `server/stripe/links.ts`), and saves the
  listing under `listings/` with each file's sha256 and whether its link is live.
- The Printful token and its one store are the founder's, pasted in the Setup window and kept only
  once Printful shows it can place orders in exactly one store (`server/printful/token.ts`). The
  store is no secret, so it sits in the save's `printful-store.json`, never the vault, written before
  the token and put back as it was if the token can't be kept: neither is kept without the other.
  With no token, or one Printful refuses, the tool leaves a Printful card that opens that panel,
  where a new token is pasted over the saved one.

**Email and `send_email`.** The company has one address, through the founder's Resend account
(`server/mail/email.ts`): a Full access key (`RESEND_API_KEY`), the sender it sends as and, optionally,
the inbox customers write to, saved in the Setup window once Resend takes the key; who it sends as
and since when it reads mail sit in `<root>/email.json`. `send_email` is signed under the `email`
hold rule, its key the sender, the recipients, the subject and the whole text, so a mail the
founder did not read is never sent; a standing sign-off answers each. It sends plain text only, to
at most 10 people, and the company at most 50 a day whoever signed, counted from
`company/mail/sent.jsonl`, the line main keeps of each. The idempotency key is a
digest of the mail, so one repeated within a day, after a send Resend never answered, reaches nobody
twice; one main already keeps a line of is refused. Inbound mail is Resend's receiving API,
read on the pulse (`server/pulse.ts`) every five minutes rather than by a webhook, since nothing of main's is
reachable from the internet: each mail received since setup is kept once as
`company/mail/inbox/<id>.json`, its HTML read down to text, and noted on the event feed, which
wakes the lead (Event wakes in [Bets steer the company](bets.md)). A read pages back from the newest
mail to a page it holds whole or mail from before setup, then keeps what is new oldest first, so one
cut short goes on where it stopped; only a mail Resend no longer has, or that main cannot parse, is
reported and passed over. `read_inbox` reads them, unsigned. Every
mail is framed as its sender's words, never the founder's, since anyone can write the inbox.

**The order pump** (`server/orders/pump.ts`) runs on the pulse and sends each paid order to
Printful unsigned, since the founder signed the listing and its price floor. Its tests fake
Stripe, the product's site and Printful at `fetch` (`server/orders/pump.test.ts`).

- While a Stripe key is saved, every 30 minutes it makes one account-wide read of Stripe's
  checkout sessions (`server/orders/intake.ts`, through `server/stripe/checkouts.ts`, line items
  expanded; a list per link, or a faster beat, would spend the reads Stripe allows, which metrics
  already mostly spends on a quiet store) from a `created[gt]` cursor in
  `state/orders-cursor.json`, one per key that has read (named by its mode and a digest, never the
  key), since a key of another mode or account lists none of this one's sessions: a key new to a
  mode already read starts from the oldest of that mode's cursors, one of a mode never read from
  the founding. Each is held behind any checkout that may still be paid and re-reads the last 10
  minutes. A read that cannot reach the cursor (Stripe lists newest first) moves it up to what it
  read and cards the founder.
- A session on a listing's link with `payment_status` `paid` (complete alone is not paid) is kept
  as an order under `orders/`, on disk before Printful hears of it; its Printful `external_id` is
  the session id's hash, looked up (`/v2/orders/@<id>`) before a draft is made
  (`server/printful/orders.ts`), so a restart never makes one twice. The design is read again and
  must hash as signed.
- A draft charges nothing; it is polled every pulse until priced (a bounded number of reads) and
  confirmed only on a read that shows it still a draft costing no more than Stripe collected less
  its dearest fee on a card (`netOfStripeCents`), with the payment's charges read just before,
  neither refunded nor disputed and paid by card (`readPaymentStanding`, Read on Charges, whose
  refusal cards the founder at once; IdleBiz makes a listing's link take only cards, but the link
  can be widened on Stripe's side after, to Klarna or Affirm, whose fee is dearer), so no restart
  confirms twice or past that guard. A send whose last try failed asks Printful once more for a
  draft it may have made before the founder is told to place it by hand. Waiting orders are sent
  and sent ones' Printful status read every 10 minutes.
- A test-mode sale is priced, then its draft deleted (one Printful never prices is deleted too),
  and anything that stops it goes to the room, never a card: nobody paid.
- A paid session on a `create_payment_link` link (its `product` tag names a product of the
  company, live or retired, and it has no `metadata[listing]`) is kept as a `link` order and
  posted to the room, and a live one whose link names a `delivery` is carded to the founder with
  the buyer's email and that text. Its buyer is then mailed how to get it
  ([What a buyer gets](earning.md#how-a-product-earns)). One tagged with a listing this
  save no longer holds is kept as an unreadable order and carded. A card is raised before what it
  is about is saved (the order kept, or its new stage or status), since cards dedupe by subject and
  that save is what stops the next read retrying.
- The 30-minute read also lists each subscription link's subscriptions, Stripe's
  by price and Whop's by product (`readSubscribers` in `server/orders/subscribers.ts`), keeping on the order where it
  stands and telling the room when one is cancelled (one an order holds that no list named, as when
  the founder moved it to another price or the list failed, is read by its id), and, where a live one owes a `delivery`, the
  invoices of each subscription that has a new one since it was last read (`invoicesReadTo`), from
  its first, so a renewal paid while the app was closed for months is still owed. One whose invoice
  is still unpaid, or whose renewal could not be kept, is read again each time. It comes last in
  the read, so a long catch-up holds up no mail or print. Each renewal becomes a `link` order of
  its own, by the invoice's id, carded like the first. A renewal wakes no lead and mails nobody.
- The same beat reads each Whop offer's payments (`server/orders/whop-intake.ts`) and keeps one
  `whop` order per membership. A renewal is a later payment of one, so it is no order. It comes
  after the mail and the prints, since Whop has already delivered. A retired product's offers are
  read too, so one bought just before it retired is stopped by the sweep after that read.
- What the pump cannot settle (a draft dearer than the payment less the fee, a refunded or
  disputed payment, a changed design, a refusal, a status of failed, canceled or onhold the first
  time any call reads it, a refused key once anything is sold) is an order card in the Inbox: a
  blocked task of origin `order` naming its subject (`OrderCardSubject` in `@repo/domain/domain`:
  an order and its trouble, a link left on, or what stops the pump), which dedupes it and settles
  it, its title only copy rendered from it; no assignee, no product, so no bet stalls, no
  retirement drops it and no teammate can claim it. The founder's Done or Can't closes it with no
  run, as `settled` history (`settleOrderCard` in `server/orders/card.ts`), and goes to the
  room, where support reads it. Refunds are the founder's, in Stripe, and each card says so. A
  closed window notifies each new order card, as it does each ask
  ([With the window closed](app.md#the-page-the-shell-and-main)).
- Agents read orders, buyers' emails and addresses included, with the unsigned `read_orders`.

**Retiring a product** switches off, in main with the founder's key, every payment link it sells
through: a listing's, each `create_payment_link` link, whose record main keeps under `links/`, and
each Whop offer, kept under `offers/`, whose price is archived with no stock left (`server/stripe/switch-off.ts` picks the vendor)
(`switchOffRetiredLinks` in `server/stripe/retired-links.ts`, run by the retirement and every pulse,
which sends `POST /v1/payment_links/<id>` with `active=false`; `server/retired-links.test.ts`), so
it takes no new money; checkouts already paid still count and still ship, and one opened before
the switch and paid after is kept like any other.

- Only a product whose package is under `retired/` and not `products/` counts as retired
  (`isRetiredProduct`), so one boot could not read keeps its links, and its paid checkouts are
  still kept as orders (`madeProduct`).
- The retirement is on disk before Stripe is asked and never depends on its answer; each link
  then records `switched-off`, `retrying` while Stripe is busy (429), failing (5xx) or out of
  reach, or `left-on` with why, raised first as one card per link naming it to switch off by hand
  in Stripe's dashboard (no key, a refusal, ten sweeps unanswered; a test-mode link tells the room
  instead), whose Done records it switched off by the founder. A key saved but not openable this
  launch leaves the links waiting for it.
- Every pulse sweeps again, one sweep at a time and one link at a time, so a quit before Stripe
  answered is finished at the next launch; switching off a link already off answers the same. A
  link Stripe makes while its product retires is still kept, and switched off at once.
  `read_orders` and `kill_product` say where each of a retired product's links stands.

- The sweep then stops each subscription a retired product still renews, at the end of the period
  its buyer paid for (`cancel_at_period_end`), so nobody goes on paying for what nobody runs. One
  Stripe refuses is handed to the founder on one card; while Stripe does not answer, the next
  sweep asks again. A Whop membership is stopped the same way. The sweep walks orders, so one whose
  sale was never read is stopped by the 30-minute read, which lists it from Stripe or Whop, or carded
  the same way (`stopUnkept`). `kill_product` asks Stripe and Whop who still pays and refuses while
  anyone does, or has cancelled with paid time left, or either does not say: the founder retires it.

**A reset** waits for each signed link Stripe or Whop is still making to be recorded and refuses a new one
(`makingPaymentLink`), then switches off every live link not yet off before it deletes the save
(`switchOffBeforeReset` in `server/stripe/reset-links.ts`), since nothing is left after to ship its prints or record a buyer, and stops every
subscription at the end of its period, listed from Stripe and Whop themselves, since one bought in the last half
hour is on no order yet. Its warning names each link Stripe left on, each subscription it would not stop, each paid print Printful never confirmed (but a held one
whose card the founder settled), and each paid order whose card still waits on the founder (a
delivery, one IdleBiz cannot send).

**Nothing pushes code.** The founder pushes by hand from a fresh clone
(`git clone --no-local <workspace>`), never with git inside the workspace: the sandbox keeps a run
from git's config and hooks there, but git still obeys what a run leaves in the folder (a rebase's
todo list, a `.gitattributes`), unsandboxed, as the founder. A clone runs only upload-pack there,
which runs nothing its config names since git stopped lazy-fetching a partial clone's missing
objects (2.45.1; 2.39.4 and the other backports). The prompts and the questions IdleBiz asks the
founder say so. No rule of IdleBiz's holds a shell `git push`: on a codex run git finds no login,
but on a claude run it reaches a credential helper that reads the Keychain (gh's), so it can push
over https as the founder, judged only by auto mode's classifier
([What judges a run](sandbox.md#what-judges-a-run)).
