---
name: first-customers
description: How to get the first real people to a product and the first of them to pay, with a playbook for each channel (people the founder knows, communities, launch sites and directories, one-to-one email, a small ad test, search pages). Use it whenever a bet is about bringing visitors or buyers, or anyone drafts a post, a listing, an outreach email or an ad.
---

# First customers

The first ten customers come one at a time, from people with the problem, by hand. Pick one
channel, do it properly, and let the number say whether it worked. Your standing instructions win
wherever this differs from them: every tool named here is described there.

## Before any channel

- [ ] One buyer, in one line, and the words they use for the problem. If nobody can write that
      line, use picking-what-to-sell first.
- [ ] A page that answers "is this for me, what do I get, what does it cost" (offer-and-pricing),
      deployed, with the analytics script in the file or layout that page is built from. Hold the
      launch only if it is missing there, or deploy says analytics is off or needs another deploy.
- [ ] The bet's mark. A `users` bet: every link anywhere goes to its landing path. The one
      rewrite in "Marking a bet's traffic" serves the home page there, so when the page is another
      one, add a rewrite of that exact path to it, listed before `/b/:bet`. A `revenue` bet: the
      page's buy button is the link made for that bet.
- [ ] The arithmetic. Work back from the target: sales needed, then visitors needed to make them.
      Strangers mostly do not buy, so guess one or two in a hundred until your own numbers say
      otherwise, and people who were referred or know the founder many times that. If the channel
      cannot bring that many, pick another or a smaller target.

## Pick one, warmest first

Take the first that fits `founder.md` and the buyer. One channel a bet, so the verdict says
something about it.

| Channel                       | Use it when                                                 | Speed           |
| ----------------------------- | ----------------------------------------------------------- | --------------- |
| People the founder knows      | `founder.md` names an audience, a list, a trade or contacts | Days            |
| A community the buyers are in | You found the place, and its rules allow it                 | Days            |
| Launch sites and directories  | Anyone can try it in a minute, or the buyer browses lists   | Days            |
| One-to-one email              | Buyers are businesses you can name, and the price earns it  | Days to weeks   |
| A small ad test               | People search for it by name, and the founder will pay      | Days            |
| Search pages                  | Many people ask one precise question                        | Weeks to months |

## Steps only the founder can take

Posting, listing, messaging from their accounts and paying for ads are the founder's. Make each
one a two-minute job:

- One ask_boss action a post. `action` names it ("Post the lease checklist in r/Landlord"),
  `instructions` give the exact URL, the rule that allows it, the best time and what to send back
  (the post's URL), `draft` is the text ready to paste, link included.
- Only a run's first ask reaches the founder, and a bet works on beside at most two waiting steps,
  so ask for the most valuable one first.
- While it waits, do what does not depend on it: the page, the free sample, answers to the three
  questions the post will get.
- When the URL comes back, read the thread (reading is free) and draft replies to real questions
  as the next action. The replies often sell more than the post.
- If they answer Can't, that channel is closed. Do not ask again.

## Playbooks

### People the founder knows

- [ ] From `founder.md`, pick up to ten people or the one audience closest to the buyer. If it
      does not say who, ask for names once, as an action.
- [ ] Draft a short message in the founder's voice for them to send themselves: why this person,
      what it does, one link, and a question that is easy to answer ("is this how you do it
      now?"). Ask for a reaction, not a favour.
- [ ] Ask the founder to send back what people said, word for word. Save it in the library:
      objections are the next version of the page.
- [ ] Never ask friends to pretend to be customers, to review or to upvote.

### A community the buyers are in

- [ ] Read its rules and its last month of posts: is promotion allowed, on which day, with which
      flair or disclosure? If it is banned, pick another place or share only the free part where
      the rules allow that.
- [ ] Write a post that is useful to somebody who never clicks: the substance first, one link at
      the end, and a plain line that the founder made it.
- [ ] Post in one community, not the same text across many. Learn, rewrite, then try the next.
- [ ] No extra accounts, no vote rings, no mass DMs, no planted questions.

### Launch sites and directories

- [ ] Show HN is for something people can try, ideally without signing up. Landing pages, sign-up
      pages, newsletters and lists are off topic there, and it asks you not to have friends upvote
      or comment. Read news.ycombinator.com/showhn.html before drafting.
- [ ] Product Hunt takes a tagline, screenshots and a first comment that says why it exists. Sharing
      the link is fine; mass-messaging for votes or paying for them is not. Read its current guide.
- [ ] Niche directories beat general ones: search for lists of tools for the buyer's trade. Hand
      the founder one action with every field filled in.
- [ ] A launch is a spike. Its visitors are curious more often than they are buyers, so judge it
      with a `users` bet unless they are the buyer.

### One-to-one email

For a business you can name, with a public reason to care. Send it with send_email.

- [ ] Find the person by reading their own site. Never a bought or scraped list, and no guessed
      addresses. read_contacts first, so nobody hears from two of you.
- [ ] Each mail is written for its reader and could be sent to nobody else: what you saw on their
      site, the problem it suggests, what you made, one link or one question. Under 120 words,
      with a subject that says what it is. If only the name would change, do not send it.
- [ ] A mail that sells is commercial mail in US law, to a business too. Each one says honestly who
      it is from, that it is an offer, carries the company's postal address and says how to stop
      hearing from you. Ask the founder once for the address to use, save it in the library, and
      send none of these before you have it. An opt-out is final: note_contact it.
- [ ] Write only to businesses in the US unless the person wrote first: many countries want
      consent before a first sales mail.
- [ ] Five to ten good ones, then stop and read what comes back. One follow-up a week later, then
      leave them alone.

### A small ad test

- [ ] Only where people already search for what you sell, and only with a budget the founder
      names. They pay the ad platform from their own account, outside the bet's budget.
- [ ] Hand over one action: the platform, up to ten exact search phrases, two ads, the landing
      URL, a hard daily cap and an end date, and what to send back (spend, clicks).
- [ ] Do the sum first: price less fees, times the share of visitors who buy, is the most a click
      may cost. If clicks cost more, do not run it.
- [ ] Count what the ads cost when you say whether it paid. The app does not see that money.

### Search pages

- [ ] One page a question, answering it fully, for questions with a buyer behind them ("lease
      template for a furnished room"), not for traffic. A page that only repeats what the first
      results say will not rank.
- [ ] A new site takes weeks or months to rank, and a bet's window is four weeks at most
      for visitors. So bet on this with the longest window, one such bet at a time beside a faster
      channel, and on a brand new domain write a page beside another bet, not as the bet.
- [ ] Give the section its own `landingPath`, a real title and description, a sitemap, and links
      from the home page. The founder adds the site to Google Search Console, as an action.

## When the window closes

- [ ] Write one note in the library, `research/channels.md`: the channel, what was posted where,
      visitors, money, and what people said.
- [ ] Nobody came: the channel or the first line was wrong. Change one of them.
- [ ] People came and nobody paid: the channel worked. Do not buy more visitors; use "Why visitors
      did not buy" in offer-and-pricing.
- [ ] Somebody paid: find out who they are and where they came from, and do that again before
      trying anything new. Write to them once as the company: what made them buy, and what nearly
      stopped them.
