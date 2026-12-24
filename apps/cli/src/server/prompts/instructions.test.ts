import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { standingInstructions, turnPrompt } from "./instructions.ts";
import { BUSINESS_TYPE_IDS } from "@repo/domain/domain";
import type { BusinessTypeId, Company, Employee } from "@repo/domain/domain";

const company = (businessType: BusinessTypeId): Company => ({
  autopilot: true,
  budget: { mode: "infinite" },
  businessType,
  createdAt: 0,
  founderName: "Ada",
  founderSpriteSeed: "s",
  id: "acme",
  leaderId: "lead",
  maxAgents: 12,
  mission: "a deal-flow newsletter",
  name: "Acme",
  revenueUsd: null,
  ships: 0,
  spentUsd: 0,
  standingSignOffs: [],
  users: null,
  workspaceDir: "/tmp/acme",
});

const employee: Employee = {
  createdAt: 0,
  deskIndex: 0,
  id: "lead",
  lastRunMetrics: null,
  lastShip: null,
  name: "Priya",
  persona: "",
  role: "analyst",
  runner: "claude",
  sessions: [],
  spriteSeed: "s",
  status: "idle",
  title: "Analyst",
};

const instructionsFor = (businessType: BusinessTypeId, lead = false) =>
  standingInstructions({
    company: company(businessType),
    employee,
    lead,
    libraryDir: "/tmp/library",
    memoryDir: "/tmp/memory",
    products: [],
  });

describe("standingInstructions", () => {
  it("says the lead picks what to build when the founder gave no pitch", () => {
    const text = standingInstructions({
      company: { ...company("software"), mission: null },
      employee,
      lead: false,
      libraryDir: "/tmp/library",
      memoryDir: "/tmp/memory",
      products: [],
    });

    assert.match(
      text,
      /## Company mission\nThe founder gave no pitch: what the company builds is the lead's pick/u,
    );
    assert.ok(instructionsFor("software").includes("## Company mission\na deal-flow newsletter"));
  });

  it("keeps a VC to selling information, and says why it never takes investment money", () => {
    const text = instructionsFor("vc");
    assert.ok(text.includes("sells information, never investment"));
    assert.ok(text.includes("Stripe's terms forbid"));
  });

  it("points a shop at Printful's tools, to US buyers", () => {
    const text = instructionsFor("ecommerce");
    assert.match(text, /printful_catalog[\s\S]*sell_print[\s\S]*US addresses only/u);
    assert.ok(text.includes("read_orders"));
  });

  it("tells every kind of business how it earns", () => {
    const sections = BUSINESS_TYPE_IDS.map(
      (type) => /## How Acme makes money\n(?<how>.+)\n/u.exec(instructionsFor(type))?.groups?.how,
    );

    for (const how of sections) {
      assert.match(how ?? "", /create_payment_link/u);
    }

    assert.equal(new Set(sections).size, BUSINESS_TYPE_IDS.length);
  });

  it("says a run can make no git repository, and how to fetch a repository's code instead", () => {
    const text = instructionsFor("software");
    assert.match(text, /cannot make a git repository[^\n]*`git clone`[^\n]*`git init`[^\n]*tar/u);
  });

  it("has the team keep a product's notes in its workspace's AGENTS.md, what a CLAUDE.md held moved in", () => {
    const text = instructionsFor("software");
    assert.ok(text.includes("in `AGENTS.md` at the root of its workspace"));
    assert.ok(text.includes("Teammates write it, not the founder"));
    assert.match(text, /`AGENTS.override.md`[^\n]*fold any into `AGENTS.md` and delete it/u);
    assert.match(text, /`CLAUDE.md`: move what one holds into `AGENTS.md`[^\n]*`@AGENTS.md`/u);
  });

  it("never tells a run to push, only that the founder does", () => {
    for (const type of BUSINESS_TYPE_IDS) {
      for (const lead of [false, true]) {
        const pushing = instructionsFor(type, lead)
          .split("\n")
          .filter((line) => /\bpush/iu.test(line));

        assert.equal(pushing.length, 1);
        assert.match(pushing[0] ?? "", /^- Pushing code: nobody on the team pushes\./u);
      }
    }
  });

  it("has a game's paid unlock checked on its server, through the skill that says how", () => {
    const text = instructionsFor("game-studio");
    assert.match(text, /paid unlock[^\n]*afterPaymentUrl[^\n]*Checking who paid/u);
    assert.match(text, /- Checking who paid:[^\n]*`checking-who-paid` skill/u);
  });

  it("has the founder deliver what a link sold through its cards, never through ask_boss", () => {
    const text = instructionsFor("software");
    assert.ok(text.includes("goes in the link's `delivery`"));
    assert.ok(text.includes("never ask_boss them to deliver"));
  });

  it("says how a page comes to be counted, before it says how a bet's traffic is", () => {
    const text = instructionsFor("software");
    assert.match(text, /- Counting visitors:[^\n]*@vercel\/analytics\/next[^\n]*script\.js/u);
    assert.ok(text.indexOf("- Counting visitors:") < text.indexOf("- Marking a bet's traffic:"));
  });

  it("points a run at each skill on the way to a first dollar", () => {
    const text = instructionsFor("software");

    for (const skill of ["picking-what-to-sell", "offer-and-pricing", "first-customers"]) {
      assert.ok(text.includes(`\`${skill}\``), skill);
    }
  });

  it("says a task starts with nothing but what was written down, and where each thing goes", () => {
    const text = instructionsFor("software");
    assert.match(text, /## What you remember\nEvery new task starts a fresh session\./u);
    assert.ok(text.includes("`MEMORY.md` in your own memory folder /tmp/memory"));
    assert.match(instructionsFor("software", true), /add the lesson of every bet that closes/u);
  });

  it("lists the print tools only to a business that sells prints", () => {
    assert.ok(instructionsFor("ecommerce").includes("**sell_print**"));
    assert.ok(instructionsFor("custom").includes("**printful_catalog**"));
    assert.ok(!instructionsFor("software").includes("**sell_print**"));
    assert.ok(!instructionsFor("vc").includes("**printful_catalog**"));
  });
});

describe("turnPrompt", () => {
  const instructions = "Mark every bet link with its path.";

  const prompt = (resumed: boolean, changed: boolean) =>
    turnPrompt({ changed, instructions, resumed, task: "work" });

  it("hands a fresh session the standing instructions ahead of its task", () => {
    assert.equal(prompt(false, false), `${instructions}\n\n---\n\nYOUR TASK:\n\nwork`);
  });

  it("does not send them again to a resumed session that already holds them", () => {
    assert.equal(prompt(true, false), "work");
  });

  it("sends them again, said to have changed, when they differ from what the session was given", () => {
    assert.equal(
      prompt(true, true),
      `Your standing instructions changed. They now read:\n\n${instructions}\n\n---\n\nYOUR TASK:\n\nwork`,
    );
  });

  it("sends the bare task when there are no instructions", () => {
    assert.equal(
      turnPrompt({ changed: true, instructions: "", resumed: false, task: "work" }),
      "work",
    );
  });
});
