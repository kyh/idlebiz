import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  actionAnswer,
  approvalAnswer,
  autonomousBrief,
  continuationBrief,
  roomTranscript,
} from "./briefs.ts";
import { RUN_COST_ESTIMATE_USD } from "@repo/domain/bets";
import type { Bet } from "@repo/domain/bets";
import type {
  BlockedAsk,
  Company,
  Employee,
  Product,
  RunMetrics,
  Task,
  TeamMessage,
} from "@repo/domain/domain";
import { UNNAMED_PRODUCT_DESCRIPTION } from "@repo/domain/domain";
import { formatUsd } from "@repo/domain/format";

const company: Company = {
  autopilot: true,
  budget: { mode: "infinite" },
  businessType: "software",
  createdAt: 0,
  founderName: "Ada",
  founderSpriteSeed: "s",
  id: "acme",
  leaderId: "lead",
  maxAgents: 12,
  mission: "a to-do app",
  name: "Acme",
  revenueUsd: null,
  ships: 0,
  spentUsd: 0,
  standingSignOffs: [],
  users: null,
  workspaceDir: "/tmp/acme",
};

const employee: Employee = {
  createdAt: 0,
  deskIndex: 0,
  id: "lead",
  lastRunMetrics: null,
  lastShip: null,
  name: "Priya",
  persona: "",
  role: "engineer",
  runner: "claude",
  sessions: [],
  spriteSeed: "s",
  status: "idle",
  title: "Founding Engineer",
};

const product: Product = {
  createdAt: 0,
  description: "the app",
  id: "app",
  lastShipAt: null,
  name: "App",
  revenueUsd: null,
  ships: 0,
  users: null,
  vercel: null,
  workspaceDir: "/tmp/acme",
};

const briefFor = (
  co: Company,
  products: Product[],
  lastRunMetrics: RunMetrics | null = null,
  stripeTestMode = false,
) =>
  autonomousBrief({
    assignment: {
      charge: false,
      closed: [],
      kind: "propose",
      newProduct: true,
      product: products[0] ?? null,
      widen: false,
    },
    bets: [],
    company: co,
    employee: { ...employee, lastRunMetrics },
    employees: [employee],
    nameOf: () => "Priya",
    problems: [],
    products,
    room: [],
    ships: [],
    stripeTestMode,
  }).description;

const line = (from: TeamMessage["from"], text: string): TeamMessage => ({
  createdAt: 0,
  from,
  id: 0,
  text,
});

describe("the team room as the team reads it", () => {
  it("names the founder and a teammate, and gives the office's news no speaker", () => {
    const room = roomTranscript(
      [
        line({ kind: "office" }, "🎲 New bet: Launch post"),
        line({ kind: "founder" }, "ship it"),
        line({ id: "lead", kind: "employee" }, "on it"),
      ],
      (id) => (id === "lead" ? "Priya" : "someone"),
    );

    assert.equal(room, "- 🎲 New bet: Launch post\n- founder: ship it\n- Priya: on it");
  });
});

describe("the brief's real numbers", () => {
  it("names the missing source rather than reporting zero", () => {
    const text = briefFor(company, [product]);
    assert.ok(text.includes("Revenue: no source connected"));
    assert.ok(text.includes("Users: no source connected"));
    assert.ok(!text.includes("Revenue: $0.00"));
  });

  it("reports live figures, per product where a deploy reports them", () => {
    const text = briefFor({ ...company, revenueUsd: 12.5, users: 340 }, [
      { ...product, users: 300 },
      { ...product, id: "site", name: "Site", users: null },
    ]);

    assert.ok(text.includes("Revenue: $12.50 lifetime"));
    assert.ok(text.includes("Users: 340 visitors"));
    assert.ok(text.includes("- App: 300 visitors"));
    assert.ok(!text.includes("- Site:"));
  });

  it("says a test-mode Stripe counts no charge rather than reporting zero", () => {
    const text = briefFor({ ...company, revenueUsd: 0 }, [product], null, true);
    assert.ok(text.includes("Revenue: Stripe is in test mode — no charge counts"));
    assert.ok(!text.includes("Revenue: $0.00"));
  });

  it("says how the numbers moved since the employee's last run", () => {
    const text = briefFor({ ...company, revenueUsd: 12.5, users: 340 }, [product], {
      at: 0,
      revenueUsd: 10,
      users: 340,
    });

    assert.ok(text.includes("+$2.50 since your last run"));
    assert.ok(text.includes("unchanged since your last run"));
  });
});

describe("the brief's budget", () => {
  it("states a capped budget as a fact, with no advice about how close it is", () => {
    const text = briefFor({ ...company, budget: { capUsd: 10, mode: "capped" }, spentUsd: 9 }, [
      product,
    ]);

    assert.ok(text.includes("AI budget: $9.00 of $10.00 spent."));
    assert.ok(!text.includes("critical work only"));
  });

  it("prices a run at the estimate the allocator counts runs in flight at, with no sizing advice", () => {
    const text = briefFor(company, [product]);
    assert.ok(text.includes(`One teammate run costs about ${formatUsd(RUN_COST_ESTIMATE_USD)};`));
    assert.ok(!text.includes("buys almost nothing"));
  });
});

const proposal = (
  widen: boolean,
  newProduct: boolean,
  co: Company = company,
  focus: Product = product,
  charge = false,
  closed: readonly Bet[] = [],
) =>
  autonomousBrief({
    assignment: { charge, closed, kind: "propose", newProduct, product: focus, widen },
    bets: [],
    company: co,
    employee,
    employees: [employee],
    nameOf: () => "Priya",
    problems: [],
    products: [focus],
    room: [],
    ships: [],
    stripeTestMode: false,
  }).description;

describe("the brief that asks for the next bet", () => {
  it("offers a new product as new ground only while the portfolio has room for one", () => {
    assert.ok(proposal(true, true).includes("create_product, then bet on it"));
    const full = proposal(true, false);
    assert.ok(!full.includes("create_product"));
    assert.ok(full.includes("a channel it has never tried — App (app) has room for one."));
    assert.ok(full.includes("already runs 5 products, all it can: a new one needs kill_product"));
  });

  it("leaves what to build to the lead when the founder gave no pitch", () => {
    const text = proposal(false, true, { ...company, mission: null });
    assert.ok(text.includes("Mission: none given — the lead picks what to build"));
    assert.ok(text.includes("The founder gave no pitch: what Acme builds is your pick."));
    assert.ok(!text.includes("name_product"));
    assert.ok(text.includes("say in the team room what the team will try and why"));
    assert.ok(text.includes("Call open_bet"));
    assert.ok(!proposal(false, true).includes("gave no pitch"));
  });

  it("has the lead name the first product with name_product while it still waits on that pick", () => {
    const unnamed = { ...product, description: UNNAMED_PRODUCT_DESCRIPTION };
    const text = proposal(false, true, { ...company, mission: null }, unnamed);
    assert.ok(
      text.includes(
        `give ${product.name} (${product.id}) its name and a one-line description of it with name_product`,
      ),
    );
  });

  it("asks for a revenue bet, and no other, of a product that won visitors and charged nobody since", () => {
    const text = proposal(false, true, company, product, true);
    assert.ok(text.includes("THIS BET IS ON REVENUE: App won its visitors"));
    assert.ok(text.includes('what it should bring in ("revenue")'));
    assert.ok(!proposal(false, true).includes("THIS BET IS ON REVENUE"));
  });

  it("has the lead write what each bet closed since taught, before opening another", () => {
    const text = proposal(false, true, company, product, false, [
      {
        budgetUsd: 5,
        claim: { landingPath: "/b/launch", metric: "users" },
        createdAt: 0,
        hypothesis: "a post brings visitors",
        id: "launch",
        productId: "app",
        readAt: null,
        reading: null,
        spentUsd: 1,
        state: { closedAt: 1, kind: "killed", moved: 3, reason: "the window closed short" },
        target: 50,
        title: "Launch",
        windowHours: 24,
      },
    ]);

    assert.match(
      text,
      /Launch \(launch\)[^\n]*KILLED[^\n]*\n {2}Believed: a post brings visitors\n[^\n]*lessons\.md/u,
    );
    assert.ok(text.indexOf("lessons.md") < text.indexOf("Call open_bet"));
    assert.ok(!proposal(false, true).includes("lessons.md"));
  });

  it("says why no open bet takes a run, rather than that none has budget left", () => {
    const text = proposal(false, true);
    assert.ok(!text.includes("no open bet has budget left"));
    assert.ok(
      text.includes(
        "no open bet can take another run: each is spent out, waiting on the founder, or has what is left covered by runs already going.",
      ),
    );
  });
});

describe("the brief that works on a bet", () => {
  const bet: Bet = {
    budgetUsd: 5,
    claim: { landingPath: "/b/launch", metric: "users" },
    createdAt: 0,
    hypothesis: "a post brings visitors",
    id: "launch",
    productId: "app",
    readAt: null,
    reading: null,
    spentUsd: 1,
    state: { kind: "open" },
    target: 50,
    title: "Launch",
    windowHours: 24,
  };

  const working = (waiting: readonly string[]) =>
    autonomousBrief({
      assignment: { bet, kind: "work", waiting },
      bets: [bet],
      company,
      employee,
      employees: [employee],
      nameOf: () => "Priya",
      problems: [],
      products: [product],
      room: [],
      ships: [],
      stripeTestMode: false,
    }).description;

  it("names the steps the founder already has, only when there are any", () => {
    const text = working(["Post the launch thread"]);
    assert.match(text, /The founder already has these steps[^\n]*\n- Post the launch thread\n/u);
    assert.ok(!working([]).includes("The founder already has these steps"));
  });
});

describe("the brief that carries the founder's answer", () => {
  const task: Task = {
    answers: null,
    assigneeId: "lead",
    attempts: 0,
    betId: null,
    completedAt: null,
    createdAt: 0,
    description: "Wire checkout to the pricing page.",
    id: "checkout",
    origin: "work",
    priority: "medium",
    productId: "app",
    state: { kind: "todo" },
    title: "Add checkout",
  };

  const briefOn = (ask: BlockedAsk, t: Task = task) =>
    continuationBrief(t, ask, "Yes, go ahead.").description;

  it("never says who asked: a leaver's ask may reach the lead", () => {
    const text = briefOn({ question: "Monthly or yearly?", type: "question" });
    assert.ok(text.includes("This task was waiting on the founder for:\n> Monthly or yearly?"));
    assert.ok(text.includes("The founder answered:\n> Yes, go ahead."));
    assert.ok(!text.includes("You previously asked"));
  });

  it("quotes every line of the ask and the answer", () => {
    const ask: BlockedAsk = {
      action: "Post the launch thread",
      draft: "Run it:\n```\nnpx acme\n```",
      instructions: "Post it.\nSend me its URL.",
      type: "action",
    };

    const text = continuationBrief(task, ask, "Done.\nhttps://x.dev/1").description;
    assert.ok(text.includes("> Post it.\n> Send me its URL."));
    assert.ok(text.includes("> ````\n> Run it:\n> ```\n> npx acme\n> ```\n> ````"));
    assert.ok(text.includes("The founder answered:\n> Done.\n> https://x.dev/1"));
  });

  it("carries the original task's description, when it has one", () => {
    const ask: BlockedAsk = { question: "Monthly or yearly?", type: "question" };
    assert.ok(
      briefOn(ask).includes("Original task: Add checkout\n\nWire checkout to the pricing page."),
    );
    assert.match(briefOn(ask, { ...task, description: null }), /Original task: Add checkout$/u);
  });

  for (const [ask, words, stored] of [
    [
      { question: "[connect:stripe] should I set up billing?", type: "question" },
      "> [connect:stripe] should I set up billing?",
      "[ask]",
    ],
    [
      { command: "npx vercel deploy --prod", rule: "deploy", type: "approval" },
      "> permission to run `npx vercel deploy --prod`",
      "[approve:deploy]",
    ],
    [
      { integration: "stripe", productId: null, reason: "to take payments", type: "integration" },
      "> a Stripe key: to take payments",
      "[connect:stripe]",
    ],
    [
      {
        action: "Post the launch thread",
        draft: "We built a thing.",
        instructions: "Post it on r/SideProject.",
        type: "action",
      },
      "> a step only a human could take: Post the launch thread\n> Post it on r/SideProject.\n> The draft they were handed:\n> ```\n> We built a thing.\n> ```",
      "[action]",
    ],
  ] satisfies [BlockedAsk, string, string][]) {
    it(`reads a ${JSON.stringify(ask)} ask in words, not as TASK.md stores it`, () => {
      const text = briefOn(ask);
      assert.ok(text.includes(words));
      assert.ok(!text.includes(stored));
    });
  }
});

describe("the founder's reply to an action", () => {
  for (const [reply, words] of [
    [{ kind: "done", note: "" }, "Done."],
    [
      { kind: "done", note: "https://reddit.com/r/x/1" },
      "Done. They sent back: https://reddit.com/r/x/1",
    ],
    [{ kind: "cant", reason: "no account there" }, "They could not: no account there."],
  ] as const) {
    it(`reads ${JSON.stringify(reply)} as ${JSON.stringify(words)}`, () => {
      assert.ok(actionAnswer(reply).includes(words));
    });
  }
});

describe("the founder's answer to a sign-off", () => {
  it("quotes the action as sent, in a fence no line of it can close", () => {
    const command = "deploy ledger to production\non Vercel project ledger # ```";
    const answer = approvalAnswer(true, { command });
    assert.ok(answer.includes(`\n\`\`\`\`\n${command}\n\`\`\`\`\n`));
    assert.ok(answer.includes("character for character"));
    assert.ok(answer.includes("It covers one run of it."));
  });

  it("tells a refused run not to work around it", () => {
    assert.match(approvalAnswer(false, { command: "deploy ledger" }), /^Not approved\./u);
  });
});
