import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { founderActions } from "../server/page/founder-actions.ts";
import { createPageRouter } from "../server/page/router.ts";
import { noteContact } from "../server/mail/contacts.ts";
import * as store from "../server/store/store.ts";
import { servePage } from "../server/test-support/page.ts";
import { foundAcme, freshSave, hire } from "../server/test-support/save.ts";
import { firstProduct, launch } from "../server/test-support/store.ts";
import { unheardConnections } from "../server/test-support/stripe-cli.ts";
import { founderShell } from "./test-support/founder-shell.ts";

const root = freshSave();
const filed: string[] = [];

servePage(
  root,
  createPageRouter({
    connections: unheardConnections(),
    founder: founderActions({
      announce: (task) => task,
      enqueue: () => null,
      file: (emp, brief) => {
        filed.push(`${emp.id}: ${brief.description}`);

        return store.createTask({ ...brief, assigneeId: emp.id, origin: "founder" });
      },
    }),
    resetGame: () => Promise.resolve(),
  }),
);

beforeEach(() => {
  filed.length = 0;
  foundAcme([hire("Mae", "General Manager"), hire("Bo")]);
});

const typing = async (...argv: string[]) => {
  const { lines, run } = founderShell(root);
  await run(...argv);

  return lines.join("\n");
};

describe("the founder's commands on the company", () => {
  it("shows the bets and kills one", async () => {
    const bet = launch(firstProduct().id);

    const shown = await typing("bets");
    assert.ok(shown.startsWith(`${bet.id}  Launch post · open · on ${firstProduct().id}`));
    assert.match(shown, /\+50 users \(no reading yet\) · \$0\.00 of \$2\.00 · \$2\.00 left/u);

    await typing("end-bet", bet.id, "--reason", "wrong crowd");
    assert.partialDeepStrictEqual(store.getBet(bet.id)?.state, {
      kind: "killed",
      reason: "wrong crowd",
    });
  });

  it("starts a product by its name, then what it is, and lists it", async () => {
    assert.equal(
      await typing("new-product", "Ledger", "Books for freelancers"),
      "Started Ledger: ledger",
    );
    assert.match(
      await typing("products"),
      /ledger {2}Ledger · unshipped\n {2}Books for freelancers/u,
    );
  });

  it("retires a product only once the person at a terminal types its id", async () => {
    await typing("new-product", "Ledger", "Books for freelancers");
    await assert.rejects(typing("retire-product", "ledger"), /needs you at a terminal/u);
    await assert.rejects(
      founderShell(root, { typed: "yes" }).run("retire-product", "ledger"),
      /not retired/u,
    );
    assert.equal(store.listProducts().length, 2);
    await founderShell(root, { typed: "ledger" }).run("retire-product", "ledger");
    assert.equal(store.listProducts().length, 1);
  });

  it("caps the budget, lifts the cap and starts the meter again", async () => {
    store.recordSpend(2);
    assert.equal(await typing("budget", "25"), "$2.00 of $25.00 used, at API prices");
    assert.equal(await typing("budget", "none", "--reset"), "$0.00 used, no cap, at API prices");
    await assert.rejects(typing("budget", "lots"), /a cap in USD, like 25, or none/u);
  });

  it("lists who works here, caps how many may, and gives one of them work", async () => {
    await typing("team-size", "5");
    assert.equal(
      await typing("employees"),
      "mae  Mae · General Manager, the lead · idle\nbo  Bo · Engineer · idle\n2 employees, 5 at most",
    );
    await assert.rejects(typing("team-size", "0"), /from 1 to 64/u);

    await typing("direct", "bo", "fix the footer");
    assert.equal(filed.length, 1);
    assert.match(filed[0] ?? "", /^bo: .*fix the footer/su);
    assert.match(await typing("chat"), /^you: @bo fix the footer$/mu);
  });

  it("signs off in advance only at a terminal, and stops from anywhere", async () => {
    await assert.rejects(typing("standing-sign-off", "deploy", "on"), /needs you at a terminal/u);
    await assert.rejects(
      founderShell(root, { typed: "yes" }).run("standing-sign-off", "deploy", "on"),
      /not signed off/u,
    );
    assert.deepEqual(store.requireCompany().standingSignOffs, []);

    await founderShell(root, { typed: "approve" }).run("standing-sign-off", "deploy", "on");
    assert.match(await typing("standing-sign-off"), /^deploy on: .*\npayments off: /u);

    await typing("standing-sign-off", "deploy", "off");
    assert.deepEqual(store.requireCompany().standingSignOffs, []);
    await assert.rejects(typing("standing-sign-off", "deploy"), /say on or off/u);
  });

  it("adds a note to the library by its title, then its text or what is piped in, and reads it", async () => {
    assert.equal(
      await typing("note", "Our pitch", "Invoices in a minute."),
      "Added our-pitch.md to the library.",
    );
    await founderShell(root, { piped: "Not on Reddit." }).run("note", "Where not to post");
    assert.match(await typing("library"), /our-pitch\.md/u);
    assert.match(await typing("library", "where-not-to-post.md"), /Not on Reddit\./u);
    await assert.rejects(typing("library", "nope.md"), /can't be shown/u);
    await assert.rejects(founderShell(root, { typed: "" }).run("note", "Empty"), /no note/u);
  });

  it("lists who the company has dealt with, and what shipped", async () => {
    noteContact("dana@studio.co", "Mae", "wants yearly billing", "Dana");
    assert.match(await typing("contacts"), /^Dana · dana@studio\.co .*\n {2}wants yearly billing/u);
    assert.equal(await typing("ships"), "Nothing shipped yet.");
  });
});
