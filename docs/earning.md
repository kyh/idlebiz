# How a product earns

Paths are short, as in [AGENTS.md](../AGENTS.md), which holds the decisions.

`BUSINESS_MODELS` in `server/prompts/instructions.ts` tells each run how its type makes money with
the tools there are: software sells once or by subscription through `create_payment_link`, a game studio a web
game's paid unlock, ecommerce prints through `sell_print` to US buyers or sells digital goods
through a link or Whop, custom whichever fits, and VC sells information only (deal memos, teardowns, a
paid newsletter). `instructions.ts` teaches the tools as one flow: an `ask_boss` action card for
any step only a human can take, `set_env` for a key the founder hands back, `sell_print` and
`read_orders` for prints, and a link's `delivery` for what the founder sends each buyer, never an
`ask_boss` card, which would block its bet. No prompt tells a run to push: the founder pushes by
hand (`instructions.test.ts` checks both).

**Checking who paid.** A product tells who paid on its own server (no tool makes a webhook): a
link's `afterPaymentUrl` sends each buyer back to a route of the product's with `session_id`, and
the route reads that checkout session with a restricted key of the product's own (Checkout
Sessions: Read, which the founder makes on an `ask_boss` action and the team keeps with
`set_env`; Subscriptions: Read too for a subscription), unlocking only a session `paid` on its link. It asks Stripe once per purchase, since
reads count against the founder's whole account, then trusts a cookie it signs with a secret of
its own; a session still `unpaid` (a bank debit clearing) is kept to check again, and a 429 or
5xx is never "not paid". A paid session id unlocks for whoever holds it, which the skill
say, with how to tie a purchase to one buyer where the product has sign-in or a database. The
`checking-who-paid` skill teaches it, with a Next.js route, and the instructions point every run there. What only the founder can
hand over, a link's `delivery` says, and the order pump cards the founder for each paid checkout
on it.

**What a buyer gets.** `create_payment_link` refuses a link that names neither an `afterPaymentUrl`
nor a `delivery`, since its buyer would get only Stripe's receipt. Before the sign-off main opens
the page with a made-up session (`openUnlockPage` in `server/orders/unlock-page.ts`): one that is
missing, locked, failing, or lands on the skill's `?unlock=retry` (its server could not ask Stripe)
makes no link. After each live sale the buyer is owed a mail (`server/orders/buyer-mail.ts`): their
own link into what they bought, that a delivery is coming, and where a subscriber cancels. The words
are main's, so the founder's sign-off on the link, which says it, covers them. Main opens the
buyer's own link first, their real session in it, as they would from another device: a page that
refuses it (the commonest cause is a route still naming an older link's id) holds the mail, tells
the lead on the third beat, and is tried each tracking beat for about a day before the founder is
handed the mail to send. That is why the skill has the route let a paid session in however often it
comes. With no company email the page is still opened, the mails wait, and one card asks for it.

**On Whop.** `sell_on_whop` uploads lessons (Markdown pages, files) from the workspace into a Whop
course only buyers can open, prices it, and answers with its checkout. Whop takes the payment, lets
the buyer in and mails them, so main opens no page, mails nobody and cards no delivery: a sale is
kept as a `whop` order, one per membership, and its renewals are not orders. Whop puts only apps in
its marketplace, so buyers come from where the team puts the link. What is sold can't be changed
from here. Every month or year means 30 or 365 days there.

**Subscriptions.** `every` (`month` or `year`) makes the price recurring. Subscribers change their
card or cancel on Stripe's own page, one portal configuration main makes and finds again by its
`idlebiz` tag (`subscriberPage` in `server/stripe/subscriptions.ts`), whose sign-in link the tool
answers with, to put on the product. A session stays `paid` after a cancellation, so the skill's
route asks about the subscription too, each day. What a renewal owes by hand, the pump cards
([Keys](keys.md#keys-and-what-spends-them)).

**Action cards.** `ask_boss` takes a question or an action (`{action, instructions, draft?}`): a
step no tool takes, such as posting from the founder's accounts, signing up, buying a domain or
verifying an email. The founder answers Done, with an optional note that reaches the run as
written (a product's own key included, by the founder's choice), or Can't, with why
(`resolveAction`). That note lands in the continuation's TASK.md, which every run can read, and
the card says so: sealing it elsewhere would narrow nothing while the runner's own transcript
holds the prompt. Only a run's first ask reaches the founder; every tool that asks says so when
its ask was dropped. The task blocks like a question's, but its bet goes on beside it, one run at a
time (Waiting on the founder, in [Bets](bets.md)), so a post nobody has made yet stops nothing else.
TASK.md keeps an action behind `[action] ` as JSON, and escapes any question starting with `[` behind `[ask] `,
so no agent's text reads back as an action, an approval or a connect ask.
