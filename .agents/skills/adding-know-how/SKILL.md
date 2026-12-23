---
name: adding-know-how
description: How to give IdleBiz's running employees new know-how, as a skill or as detail in one, from an article, a video, a thread, notes or an idea. Use when someone shares something the employees should know or be better at, or asks to add, change or drop a skill in apps/cli/resources/skills.
---

# Adding know-how

The employees' skills are markdown in `apps/cli/resources/skills/<name>/`. Adding a
folder is the whole change: both runners list every skill there to every run, with its description,
and load the body only when a task fits. No code names a skill, and none should have to.

## 1. Read the source for what changes a decision

Open what was shared and pull out what an employee would do differently for having read it: a step,
a test, a number, an order, a thing never to do. Drop the story, the author's pitch and anything a
good model already does unprompted. If nothing is left, say so rather than add a skill.

Check each claim that carries a number, a price, a rule or a law against a primary source, and put
the date beside what will go stale. Write it in your own words: the text ships in the app.

## 2. Pick where it goes

| What it is                                                      | Where                                                        |
| --------------------------------------------------------------- | ------------------------------------------------------------ |
| Sharpens work a skill already covers                            | That skill. Replace the weaker line, don't add one beside it |
| Detail only some of a skill's runs need (one channel, one site) | `references/<topic>.md` in that skill, cited from its body   |
| A new kind of work, with its own moment to load it              | A new skill                                                  |
| True of one company, not all                                    | Not here: its library, by the Company panel's note           |
| A rule no run may miss, whatever it works on                    | `server/prompts/instructions.ts`, which every run pays for   |

Prefer the first two. Two skills whose descriptions fit the same task compete, and a run loads one.

## 3. Write it

- **Description**: what it covers, then "Use it when…" with the words a task would use. It is all a
  run sees before choosing, and every run pays for it: 500 characters at most.
- **Body**: the steps in order, most important first, since a long session keeps only a skill's
  start. Checklists for what must be done, a table for a choice, 12 KB at most. Name the company
  tools a step uses as `server/tool-specs.ts` spells them.
- **Fit**: steps only the founder can take are an `ask_boss` action. Nothing it says may go round a
  sign-off, invent proof, spam, or promise income. Say that the standing instructions win.
- **Hand-offs**: say which skill comes before or after, and add the pointer there too.

## 4. Check it

- `node --test src/server/agents/bundled-skills.test.ts` from `apps/cli` holds the frontmatter, the
  sizes, that each reference is cited and there, and that every tool named exists.
- Read the other skills' descriptions beside yours: for a task you have in mind, only one should fit.
- Employees get it from the next launch: main lays the skills out for both runners as it starts.
- `docs/runs.md` ("Skills") lists what each skill is for: add a new one there.
