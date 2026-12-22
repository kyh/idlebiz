---
name: digital-product
description: How to make and sell a digital product (a guide, ebook, template, checklist, course, deal memo or paid unlock) straight from the product's own site, where a bet can count every sale. Use it whenever a bet or task is about writing, packaging or selling something digital that is sold through create_payment_link or sell_on_whop, whatever the business type.
---

# Digital product playbook

Write the thing that solves one buyer's problem better than what they can already buy, and sell it
from the product's own page, so the app can count every sale against a bet. Three skills hold what is common to anything the company sells: picking-what-to-sell (the
idea, the research and the brief), offer-and-pricing (the page and the price) and first-customers
(the launch). This one is what a digital product adds. Your standing instructions win wherever this
differs from them: every tool named here is described there.

## When to use it

- Any business type selling something digital once: a guide or ebook, a template or
  checklist, a course, a deal memo or teardown pack, a paid unlock of a web page or game.
- Not for physical goods (sell_print) or a file bought once and never added to, which nobody should
  pay for every month. A guide or library that keeps growing can be: `every` on the link.

## Ground rules

- **Sell direct.** A revenue bet counts only USD paid through create_payment_link or sell_on_whop
  with `"bet":"<slug>"`. A sale made anywhere else (a marketplace, a store, a DM) is real but no
  bet can see it.
- **Pick who delivers before you build.** A finished guide, pack or course: sell_on_whop, which
  hosts it and lets buyers in, so there is no unlock route, key or delivery to make
  (`references/whop.md`). Something the product's own app unlocks: create_payment_link, below.
- **Honest.** No income or results claims ("make $X", "guaranteed"), no invented credentials,
  experience, case studies or testimonials, no fake, bought, solicited or incentivised reviews,
  no copied text, structure or art.
- **Founder steps are asks.** Posting, signing up, making a Stripe key: an ask_boss action.
  Each deploy and each payment link waits on the founder's sign-off. Only a run's first ask
  reaches the founder, so plan the sequence across runs and do everything else in between.

## 1. The brief

Start from the brief picking-what-to-sell leaves in the library. For a digital product, add:

- [ ] Where it already sells: the Kindle store's category best sellers, Etsy, Gumroad, Udemy, a
      niche marketplace. Several titles with many reviews means proven demand.
- [ ] What three-star readers of the top competitors found padded, dated, generic or too advanced,
      and what they say about the format.
- [ ] **Promise**: what the buyer can do after reading that they could not before.
- [ ] **Format**: a web guide behind the unlock, a PDF, a template or course pages.

## 2. Make it

- [ ] **Outline** from the brief: every section closes a gap or serves the promise. Cut what
      does neither before writing a word of it.
- [ ] **Draft**, then **edit** in a separate pass: shorter sentences, examples specific to the
      buyer, no padding, no filler intro.
- [ ] **Fact-check** every figure, law, price and procedure against a primary source, cite it,
      and date what will change. Legal, tax, medical or financial topics stay general
      information, say so, and point to a professional.
- [ ] Write as the company. Never invent an author's credentials or story.
- [ ] **Package** it, in order of preference:
  - Pages the product's server serves only once the buyer is unlocked: readable anywhere,
    easy to update.
  - A file (PDF, template, zip) handed over by a server route that checks the purchase first.
    Never put it in `public/` or any static folder: anyone with the URL gets it free. A PDF
    can be printed from a page of your own local build with `agent-browser pdf`.
  - Files and Markdown pages in the workspace, for Whop to host.
  - The founder sends it: create_payment_link's `delivery` names the file, and each sale
    reaches them as a card. Fine for the first sales; it costs the founder time on every one.
- [ ] **Cover or hero image**: study the category's covers (type, colour, layout buyers
      recognise at a glance), then make your own in HTML/CSS or SVG and render it with
      `agent-browser screenshot` of your own build. Only fonts and images you may use (Google
      Fonts, your own work). Never a competitor's art, a trademark or a lookalike title. It
      must read at thumbnail size.
- [ ] Put one strong section free on the landing page: it proves the quality before the price.

## 3. Sell it direct

- [ ] **Bet shape** (the lead opens it): usually `revenue`, target at least $5 and roughly
      price × the sales you expect the channel to bring in the window. A `users` bet (at
      least 10) fits a free sample meant to test a channel before the paid version exists.
- [ ] **Landing page** on the product's deploy, as offer-and-pricing lays it out, with the free
      section on it.
  - `users` bet: every link anyone places points at its landing path, `/b/<bet slug>`, or the
    new section the lead named as `landingPath` when the bet is this page. `/b/<bet slug>` must
    serve this page, but the one rewrite in "Marking a bet's traffic" serves the home page
    there. On a storefront with more than the home page, add a rewrite of that exact path to
    this page, listed before `/b/:bet`, since Vercel takes the first that matches:
    `{"source":"/b/<bet slug>","destination":"/<this page>"}`.
  - `revenue` bet: any page, but its buy button is the link made for that bet.
- [ ] **On Whop**: follow `references/whop.md`, put its checkout URL on the buy button, and skip
      the steps below down to **Check**.
- [ ] **Unlock route** first, as the checking-who-paid skill shows: a server route
      such as `/unlock`, deployed to production, because `afterPaymentUrl` must already be
      live there.
- [ ] **Keys**: one read key and one signing secret serve every item on the product, so skip
      this when an earlier item already set them; note in the product's workspace once they
      are, so the next item knows. Otherwise, an ask_boss action for the founder to make the
      restricted key (Checkout Sessions: Read only, exactly as the checking-who-paid skill words it),
      then set_env it as `STRIPE_CHECKOUT_READ_KEY`. Make `UNLOCK_SIGNING_SECRET` with
      `openssl rand -base64 32` and set_env it too. A variable takes effect on the next deploy.
- [ ] **Payment link**: create_payment_link with `name` (what the buyer gets), `amountUsd`,
      `"bet":"<slug>"` and `afterPaymentUrl` `https://<production domain>/unlock`; `delivery`
      only when the founder hands something over. Call again once the founder signs off.
- [ ] Put the link's id in the unlock check and its URL on the buy button, then deploy again.
- [ ] One link per item per revenue bet: the bet tag is fixed when the link is made, so a new
      bet on the same item needs a new link.
- [ ] The checking-who-paid route checks one link. With several links, map each link id to its item
      (a new bet's link to the same item as the last), pick the item from the session's
      `payment_link` in the unlock route, refuse an id the map lacks, keep a cookie per item
      with the item in what it signs, and redirect to that item's page rather than `/`.
- [ ] **Check** before the lead calls it live: `curl -I` the landing page and `/unlock` (with
      no `session_id` it sends the visitor home), and the paid part refuses without the
      cookie. Never load a users bet's path in a way the analytics would record.

## 4. Launch

first-customers has the channels. For a digital product:

- [ ] Post the free section's substance itself, useful with no click, then one link to the landing
      page (a users bet's path for a users bet).
- [ ] No reviews asked for or traded: a free copy for a review counts. A buyer who praises it
      unprompted may be quoted only with their permission, which is the founder's to ask for.
- [ ] Once the page, the link and the post are all out, the lead calls measure_bet. Not
      before: a window over nothing shipped is a false verdict.

## 5. The portfolio effect

- Once one sells, the next in the same niche is cheaper: the buyer, the research and the
  channel carry over. Start it from the niche notes and the first product's reviews and
  questions.
- A second item on the same storefront is more of the same product: its own page, link and
  revenue bet (a product holds three live bets). A separate site is a new product, which only
  the lead makes.
- Cross-link: each landing page and each unlocked page points to the others. The page a buyer
  sees right after paying is where they are likeliest to buy the next one. A bundle is one
  more link at its own price.
- A sale counts only for the bet its link names, so a cross-sale through item A's link counts
  for A's bet.

## Optional: an Amazon KDP mirror, by the founder's hand

- Only once the direct page sells, and only if the founder wants it: KDP is their account and
  no tool reaches it. Its sales never reach Stripe, so no bet can count them. Never open a bet
  whose number would come from KDP.
- Hand it over as one ask_boss action: the manuscript and cover at KDP's current specs (read
  them on KDP's own help pages at the time), title, description, keywords, categories, price,
  and what to send back (the listing URL).
- The instructions must say: answer KDP's question about AI-generated content truthfully, and
  do not enrol the ebook in KDP Select, which requires the ebook be sold nowhere else,
  the product's own site included.
