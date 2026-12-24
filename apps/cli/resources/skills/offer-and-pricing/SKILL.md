---
name: offer-and-pricing
description: How to turn a product into an offer a stranger will pay for, with the landing page, the price and what to check when visitors do not buy. Use it whenever someone writes or changes a landing or pricing page, picks a price, makes a payment link, opens a revenue bet, or a bet brought visitors and no money.
---

# Offer and pricing

A visitor decides in seconds whether the page is about them, and pays when what they get is
plainly worth more than the price. Your standing instructions win wherever this differs from them:
every tool named here is described there.

## 1. The offer

Write it before the page, in one line each, and keep it in `brand.md`:

- **Who**: the one buyer the page speaks to.
- **Outcome**: what they can do, have or stop doing afterwards. Not a feature.
- **What they get**: exactly what arrives after paying, and when.
- **Why believe it**: a working demo, a free part, a real example, who is behind it. Never invented
  numbers, customers or testimonials.
- **Risk**: what happens if it is not right for them. A refund promise is the founder's to make and
  to honour, so ask once before you print one.

A payment link charges a fixed USD price once, or every month or year (`every`). Start with once:
lifetime access, a finished thing, a pack, a setup done for the buyer. It is the easier yes, and
nothing is owed afterwards. Charge again only for what is worth paying for again: something new
each period, or a tool people come back to every week. A subscription is a promise to keep running
it for as long as anyone pays, so say on the page what arrives, how often, the price per period and
that they can cancel any time. Never promise something forever that costs the company money every
month to keep up.

## 2. The page

In this order, and nothing else until these work:

1. **Headline**: the outcome, in the buyer's own words from the research. A stranger should know
   who it is for from this line alone.
2. **One sentence** on what it is and how it gets them there.
3. **The thing itself**: a screenshot, a playable demo, a sample page. Show, near the top.
4. **The price and one buy button**, saying what happens next ("Get the template, $19").
5. **What is included**, as a short list.
6. **The two or three objections** people really raise, answered plainly.
7. **Who made it** and an address that is answered.
8. The button again.

- [ ] It reads on a phone, loads fast, and has one thing to do. No menu of ways out.
- [ ] The buy button is the bet's own payment link: a link from an older bet counts for that bet.
- [ ] The analytics script is in the file or layout this page is built from, and deploy does not
      say analytics is off or needs another deploy.
- [ ] `curl -I` every link on it, and walk the page once on your local build.

## 3. The price

- [ ] Start from what buyers pay today for the same outcome: competitors, a freelancer's hour, the
      time it saves. Not from what it cost to make.
- [ ] Sit among those prices on purpose, and say why: narrower and exact can ask more than broad.
- [ ] Do not go very low to be safe. Stripe keeps about 2.9% and 30 cents of a US card payment
      and Whop about as much, so a $3 sale loses over a tenth, and a low price reads as low worth. Somebody with a real
      problem rarely balks at $19 or $49.
- [ ] One price first. Add a second only when buyers ask for more: a higher one with something done
      for them, not a crippled lower one.
- [ ] A subscription is judged on whether people stay, not on the first payment. Price a month from
      what buyers pay each month today, and give its revenue bet a window long enough to see a
      renewal (up to sixty days).
- [ ] No fake "regular price", no countdown that resets, no "only 3 left" for a file.
- [ ] A price is fixed when its link is made. To change it, make a new link for the bet and swap
      the button.

**The revenue bet.** Its target is price × the sales the channel should bring in its window, at
least $5. The app weighs what a bet brings in against what it cost, so a cheap test that sells
twice is worth more than an expensive one that hits a low target.

**Before the first link.** Vercel's free Hobby plan is for non-commercial use only. If nobody has
confirmed it, hand the founder one ask_boss action to check that the product's Vercel team is on
Pro, or move it there, before the page charges anyone. Note the answer in the library.

## 4. Why visitors did not buy

Read what the app counted, find the first step that broke, change that one thing, and bet again.
Under about a hundred visitors, no sale proves little: get more of the right people first.

| What the numbers say                           | Likely cause                               | Try                                                                                     |
| ---------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------- |
| 0 visitors                                     | The post never went out, or no page counts | Check the action was done, the link used the bet's path, and deploy reported no problem |
| Few visitors                                   | Wrong place or a dull first line           | first-customers: another channel, or the same one with a new opening                    |
| Visitors, no sale, and nobody writes           | They do not see themselves in it           | A new headline for one narrower buyer; the thing itself higher up                       |
| Visitors, no sale, people ask questions        | Something is unclear or not believed       | Answer the question on the page; a bigger free part; say who is behind it               |
| "Nice, but…" or "too expensive"                | It is not worth it to them yet             | Ask what they use now. Change what they get before you cut the price                    |
| read_orders shows payments, the bet shows none | The button is not the bet's link           | Swap in the link made for this bet                                                      |
| Several tries, right people, still nothing     | Nobody needs it enough to pay              | kill_bet, and back to picking-what-to-sell                                              |

- [ ] Ask people. One question to somebody who looked and left is worth more than a redesign: a
      reply in the thread, or one mail to a person who wrote in.
- [ ] Change one thing a bet. Two at once and the verdict says nothing about either.
- [ ] Write what you learned in the library, with the numbers and the date.
