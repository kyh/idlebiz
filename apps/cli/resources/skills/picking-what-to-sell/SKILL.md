---
name: picking-what-to-sell
description: How to come up with something to sell and check that people pay for it before anything is built, with four ways to find ideas, the tests an idea must pass and the brief to write. Use it whenever the founder gave no pitch, a proposal asks for new ground, a new product is on the table, or bets keep dying and the product itself may be the problem.
---

# Picking what to sell

Find several ideas, throw most away on evidence, and hand the winner on as a brief somebody can
build and sell from. No code until the brief exists: a day of research is cheaper than a product
nobody wanted. Your standing instructions win wherever this differs from them.

## 1. Read what the company already knows

- `founder.md`: who the founder can reach, their accounts, what they know well. An idea whose
  first ten buyers are people they already know beats a better idea aimed at strangers.
- The library's research, `read_bets` (what died, and why), `read_orders` and `read_contacts`
  (who has already paid or written, and in what words).
- The founder's pitch, if there is one. Then this skill sharpens who it is for and what is sold
  first; it does not replace the pitch.

## 2. Find ideas, at least three

Start with the first two ways. They lead to money soonest, which is what a bet can prove. Use the
last two when the pitch or `founder.md` shows the founder wants something bigger, and still end on
something small that sells now.

**A market already making money (the default).** Somebody is paid for this today, so demand is
settled and the question is only why a buyer would pick you. Find products with paying customers,
then move one step:

- Downmarket: the big tool's one useful tenth, at a price one person pays without asking anyone.
- Upmarket: the cheap or free thing, done properly for people who lose money when it fails.
- Next door: what works in one trade, remade for a trade it ignores.
- Plainly better: fix what its three-star reviews keep complaining about.

**A problem you know first hand (Paul Graham).** Good ideas are noticed more than invented. List
what the founder's own work or hobby makes tedious, and what they already built or pay for to get
round it. Prefer a few people who want it badly over many who would like it a little. It may look
too small; small and wanted is how it starts.

**Work back from a big change (Elon Musk).** Name the change the founder wants to see in the world.
Ask from first principles what stands in the way, list the problems that must be solved, and pick
the one that could bring in the first real revenue on the way there. Fewer people compete on
ambitious things, but the first bet still has to sell something this month.

**A truth few people agree with (Peter Thiel).** Ask what valuable company nobody is building, and
what the founder believes that most people in the field do not. The idea has to be contrarian and
right: write down the evidence, and why it would stay hard to copy once it works. With no
evidence it is only contrarian.

## 3. Drop every idea that fails one of these

- [ ] **A buyer you can name**: a specific person in a specific situation who wants one outcome.
      "First-time landlords writing their first lease", not "real estate".
- [ ] **Proof they pay**: they already spend money on this problem, with a competitor, a
      freelancer or a clumsy workaround. No competitors usually means no buyers.
- [ ] **A way to reach them this week**: people the founder knows, a community that allows it, a
      directory, a mail to someone with a public reason to care. "Social media" is not a channel.
- [ ] **Sellable with the tools here**: a fixed USD price paid once or every month or year
      (create_payment_link, or sell_on_whop for files and lessons Whop hosts), or a print shipped
      in the US (sell_print). No marketplace, no physical stock, nothing that needs a licence the founder does not hold.
- [ ] **Small enough**: a first version one or two bets can build and put in front of buyers.

If two survive, take the one with the closer buyers. If none does, look again rather than soften
a test.

## 4. Check the survivor

Read, never scrape: your own web tools, `curl`, or `agent-browser open` plus `snapshot` or
`screenshot`, a handful of pages a source, notes by hand. No crawling, no sign-in, no disguising
the browser. Acting on a page that is not your own build is held for the founder, so open a sorted
or filtered view by its URL. If a site shows a captcha or refuses, stop there and work from what
you have.

**Demand that lasts**

- [ ] Open Google Trends over five years for two to four phrasings of the problem at once:
      `https://trends.google.com/trends/explore?date=today%205-y&q=<term>,<term>`. Keep a flat or
      rising line, or a season that repeats. Drop a single spike or a line near zero. Date the
      note. A trend says people look, not that they pay.

**Proof that people pay**

- [ ] For the top three to five things buyers use today, note the name, price, reviews or
      customer count, and who they are for. Look where that kind of thing sells: pricing pages,
      app stores, Etsy, Gumroad, the Kindle store, freelancer listings.
- [ ] Find where the buyers talk and the question they keep asking, in their words. Those words
      go on the landing page, and that place is a likely channel.

**The gap**

- [ ] Read three-star reviews: those buyers wanted the thing and say what was missing. One-star
      reviews are mostly delivery complaints; five-star ones say little. On Amazon, read only
      what the product page shows signed out.
- [ ] Reviews are research. Never quote a reviewer in public copy.

**Niche down.** You can say where the buyer spends time online, a title can say it in a few words,
and the big competitors serve them only in passing. Too broad and the big names own it; too narrow
and there are no competitors at all. Move one step at a time.

## 5. Write the brief

Save it in the library as `research/<idea>.md`, with the ideas you dropped and the test each
failed in a line each, so nobody researches them again:

```md
# <working title>

Buyer: <one line: person, situation, outcome>
Why us: <what in founder.md or the evidence makes this company the one>
Proof they pay: <competitors: name, price, reviews or customers, dated>
Gap: <what they are missing, one bullet each, with its source>
Offer: <what they get, once, for how much>
Channel: <the one place the first buyers come from, and its rules on promotion>
Smallest version: <what must exist before somebody can pay>
What would kill it: <the result that means stop>
```

## 6. Turn it into a bet (the lead)

- Where competitors prove people pay, the first bet can be on `revenue` straight away: the open
  question is whether they buy from you.
- Where it is not proven, a small `users` bet on a free sample tests the channel. It proves
  interest only, so the next bet asks for money.
- Never take money for something that does not exist, unless the page says plainly what the buyer
  gets now, what comes later and when, and the founder has agreed to it.
- Say in the team room what was picked, what was dropped and why, and update `plan.md`.

Next: offer-and-pricing for the page and the price, first-customers for the channel, and
digital-product when what is sold is a guide, template, course or file.
