import { unreachable } from "@repo/domain/errors";
import {
  MAX_LIVE_PRODUCTS,
  RUN_COST_ESTIMATE_USD,
  betGoal,
  betMoney,
  betProgress,
  ledgerOrder,
} from "@repo/domain/bets";
import type { CompanyEvent } from "@repo/domain/company-events";
import type { Bet } from "@repo/domain/bets";
import {
  INTEGRATION_LABELS,
  UNNAMED_PRODUCT_DESCRIPTION,
  businessTypeById,
  isLead,
} from "@repo/domain/domain";
import type {
  ActionReply,
  BlockedAsk,
  Company,
  Employee,
  IntegrationKind,
  Product,
  Routine,
  RunMetrics,
  Task,
  TaskIn,
  TeamMessage,
} from "@repo/domain/domain";
import { formatUsd } from "@repo/domain/format";
import type { HoldRuleId } from "@repo/domain/hold-rules";

export interface TaskBrief {
  title: string;
  description: string;
}

const roomLine = (message: TeamMessage, nameOf: (id: string) => string) => {
  const { from, text } = message;

  switch (from.kind) {
    case "founder": {
      return `- founder: ${text}`;
    }

    case "office": {
      return `- ${text}`;
    }

    case "employee": {
      return `- ${nameOf(from.id)}: ${text}`;
    }

    default: {
      return unreachable(from);
    }
  }
};

export const roomTranscript = (messages: readonly TeamMessage[], nameOf: (id: string) => string) =>
  messages.map((message) => roomLine(message, nameOf)).join("\n") || "(no messages yet)";

const movedBy = (now: number, then: number | null | undefined, money: boolean) => {
  if (then === null || then === undefined) {
    return "";
  }

  const delta = now - then;

  if (delta === 0) {
    return "; unchanged since your last run";
  }

  const shown = money ? formatUsd(Math.abs(delta)) : `${Math.abs(delta)}`;

  return `; ${delta > 0 ? "+" : "−"}${shown} since your last run`;
};

const revenueLine = (company: Company, since: RunMetrics | null, stripeTestMode: boolean) => {
  if (stripeTestMode) {
    return '- Revenue: Stripe is in test mode — no Stripe charge counts; request_integration "stripe" for the founder to swap the Stripe key IdleBiz charges with for a live one so revenue can be counted.';
  }

  return company.revenueUsd === null
    ? '- Revenue: no source connected (no Stripe or Whop key) — nothing is being charged yet; request_integration "stripe" (or "whop" for what sell_on_whop sells) so revenue can be counted.'
    : `- Revenue: ${formatUsd(company.revenueUsd)} lifetime (Stripe and Whop, live${movedBy(company.revenueUsd, since?.revenueUsd, true)}).`;
};

const realNumbers = (
  company: Company,
  products: readonly Product[],
  since: RunMetrics | null,
  stripeTestMode: boolean,
) => {
  const revenue = revenueLine(company, since, stripeTestMode);

  const users =
    company.users === null
      ? '- Users: no source connected — nobody can see traffic; a product deployed on Vercel reports visitors (request_integration "vercel").'
      : `- Users: ${company.users} visitors across products (Vercel Web Analytics, live${movedBy(company.users, since?.users, false)}).`;

  const perProduct = products
    .flatMap((p) => (p.users === null ? [] : [`  - ${p.name}: ${p.users} visitors`]))
    .join("\n");

  return [revenue, users, perProduct].filter((line) => line.length > 0).join("\n");
};

const budgetLine = (company: Company) => {
  if (company.budget.mode !== "capped") {
    return `AI spend so far: ${formatUsd(company.spentUsd)} (no cap set).`;
  }

  return `AI budget: ${formatUsd(company.spentUsd)} of ${formatUsd(company.budget.capUsd)} spent.`;
};

/** What the allocator decided this run is for: an `Allocation` with its ids resolved. */
export type Assignment =
  | {
      kind: "work";
      bet: Bet;
      /** The steps of this bet's already waiting on the founder, as each was asked. */
      waiting: readonly string[];
    }
  | { kind: "settle"; bet: Bet }
  | {
      kind: "propose";
      product: Product | null;
      widen: boolean;
      newProduct: boolean;
      charge: boolean;
    };

const betLine = (bet: Bet) => {
  const st = bet.state;
  const head = `- ${bet.title} (${bet.id}) on ${bet.productId}: ${betGoal(bet)} (${betProgress(bet)}), ${betMoney(bet)} spent`;

  switch (st.kind) {
    case "open": {
      return `${head} — open`;
    }

    case "measuring": {
      return `${head} — measuring until ${new Date(st.until).toISOString()}`;
    }

    case "won": {
      return `${head} — WON (moved ${st.moved})`;
    }

    case "killed": {
      return `${head} — KILLED (${st.reason})`;
    }

    default: {
      return unreachable(st);
    }
  }
};

/** How a bet's result gets counted: the one thing its work must never skip. */
export const betMark = (bet: Bet) =>
  bet.claim.metric === "users"
    ? `It counts only visitors who land on ${bet.claim.landingPath} (or a page under it) of ${bet.productId}'s deploy: every link this bet places anywhere must point there, and the path must serve a real page — see "Marking a bet's traffic" in your instructions.`
    : `It counts only captured USD charges made for it: charge only with create_payment_link, sell_on_whop or sell_print and "bet":"${bet.id}", which marks every payment as this bet's.`;

const STANDING_NAMES = {
  deploy: "deploys",
  email: "outgoing email",
  payments: "payments",
} satisfies Record<HoldRuleId, string>;

/** What the team room hears when the founder starts or stops signing off on a rule in advance. */
export const standingSignOffNews = (rule: HoldRuleId, on: boolean) =>
  on
    ? `✅ The founder now signs off on ${STANDING_NAMES[rule]} in advance: each one held for them is approved as it is asked.`
    : `✋ The founder signs off on ${STANDING_NAMES[rule]} by hand again: each one waits for them.`;

/** What the team room hears when a held call is approved under the founder's standing sign-off. */
export const standingApprovalNews = (command: string) =>
  `✅ Approved under the founder's standing sign-off: ${command}`;

/** What the team room hears when a bet opens or changes state. */
export const betNews = (bet: Bet) => {
  const st = bet.state;

  switch (st.kind) {
    case "open": {
      return `🎲 New bet: ${bet.title} — ${bet.hypothesis}`;
    }

    case "measuring": {
      return `⏳ ${bet.title}: spending stopped — the number has ${bet.windowHours}h to answer.`;
    }

    case "won": {
      return `🏆 Bet won: ${bet.title} — it brought in ${betProgress(bet)} ${bet.claim.metric}.`;
    }

    case "killed": {
      return `🪦 Bet killed: ${bet.title} — ${st.reason}.`;
    }

    default: {
      return unreachable(st);
    }
  }
};

const VERDICTS_SHOWN = 6;

/** The ledger as the team reads it, in the brief and from read_bets. */
export const betLedger = (bets: readonly Bet[]) =>
  ledgerOrder(bets, VERDICTS_SHOWN).map(betLine).join("\n") || "(no bets yet)";

interface AssignmentBrief {
  title: string;
  focus: Product | null;
  lines: string[];
}

const noPitch = (company: Company, products: readonly Product[]) => {
  const unnamed = products.find((p) => p.description === UNNAMED_PRODUCT_DESCRIPTION);

  const naming = unnamed
    ? `, give ${unnamed.name} (${unnamed.id}) its name and a one-line description of it with name_product`
    : "";

  return `The founder gave no pitch: what ${company.name} builds is your pick. Load the picking-what-to-sell skill, choose something its business type can sell with the tools here${naming}, say in the team room what the team will try and why, and keep it in the product's AGENTS.md. Bets whose number does not move get killed, so pick, bet small and move on.`;
};

const assignmentBrief = (
  assignment: Assignment,
  {
    company,
    products,
    isLeader,
  }: { company: Company; products: readonly Product[]; isLeader: boolean },
): AssignmentBrief => {
  switch (assignment.kind) {
    case "work": {
      const { bet, waiting } = assignment;

      return {
        focus: products.find((p) => p.id === bet.productId) ?? null,
        lines: [
          `THIS RUN SPENDS AGAINST A BET: "${bet.title}" (${bet.id}).`,
          `Hypothesis: ${bet.hypothesis}`,
          `It wins only if it brings in ${betGoal(bet)} (so far: ${betProgress(bet)}) — the app judges that from the live number, not from what anyone reports. ${betMark(bet)}`,
          `${betMoney(bet)} of its budget is spent; when the budget runs out the work stops. Once the lead calls the work live, the number gets ${bet.windowHours}h to answer.`,
          ...(waiting.length === 0
            ? []
            : [
                `The founder already has these steps of this bet, not done yet, and each comes back as a task of its own:\n${waiting.map((step) => `- ${step}`).join("\n")}\nIf this run neither finds work beside them nor asks for another step, nobody works on the bet again until the founder answers.`,
              ]),
          `If the next step is waiting on the founder (a connection, an approval, an action) and a teammate has already asked, do not ask again: do what can be done without it, or stop.`,
          `Do the one thing most likely to move that number. Shipping is not the goal; the number is.`,
          isLeader
            ? `When the work that could move it is out the door, call measure_bet so the spending stops and the clock starts. If the bet is plainly dead, kill_bet and say why.`
            : `If you believe the work that could move it is already out the door, tell the lead in the team room.`,
        ],
        title: `Bet: ${bet.title}`,
      };
    }

    case "settle": {
      const { bet } = assignment;

      return {
        focus: products.find((p) => p.id === bet.productId) ?? null,
        lines: [
          `A BET IS OUT OF BUDGET AND NEEDS YOUR CALL: "${bet.title}" (${bet.id}) has spent ${betMoney(bet)} and brought in ${betProgress(bet)}. Nobody works on it until you decide.`,
          `If the work that could move the number is really out the door — deployed, posted, reachable — call measure_bet: it then has ${bet.windowHours}h to bring in ${betGoal(bet)}.`,
          `If it is not, a clock would only produce a false verdict: kill_bet with the honest reason, and if the hypothesis still deserves a test, open it again with a budget that covers the work.`,
          `Decide this run: one that ends with no measure_bet, kill_bet or ask to the founder closes the bet unmeasured. Do not do the work yourself here.`,
        ],
        title: `Settle the bet: ${bet.title}`,
      };
    }

    case "propose": {
      const { charge, product, widen, newProduct } = assignment;

      const where = product
        ? `${product.name} (${product.id}) has room for one`
        : "every product already carries all the live bets it can";

      const newGround = newProduct
        ? `Go somewhere new: a product the company does not have yet (create_product, then bet on it) or a channel it has never tried — ${where}.`
        : `Go somewhere new: a channel it has never tried — ${where}. The company already runs ${MAX_LIVE_PRODUCTS} products, all it can: a new one needs kill_product to make room first.`;

      return {
        focus: product,
        lines: [
          `NOTHING IS FUNDED RIGHT NOW: the team only spends against bets, and no open bet can take another run: each is spent out, waiting on the founder, or has what is left covered by runs already going. Opening the next one is your job this run.`,
          ...(company.mission === null ? [noPitch(company, products)] : []),
          widen ? newGround : `${where}.`,
          ...(charge && product !== null
            ? [
                `THIS BET IS ON REVENUE: ${product.name} won its visitors, and no bet since has asked any of them to pay. More visitors would prove nothing new.`,
              ]
            : []),
          `Call open_bet with a falsifiable hypothesis, what it should bring in (${charge ? '"revenue"' : '"users" or "revenue"'}) and how much of it, a budget cap in USD small enough to lose, and how many hours the number gets to answer. One teammate run costs about ${formatUsd(RUN_COST_ESTIMATE_USD)}; spending it out stops the work but does not start the clock — you do, with measure_bet, once the work is really live. Then delegate the first pieces of work to it with "bet":"<slug>".`,
          `A product whose bets keep dying is a candidate for kill_product: its package is archived, its budget goes to the others.`,
        ],
        title: `Open the next bet for ${product?.name ?? company.name}`,
      };
    }

    default: {
      return unreachable(assignment);
    }
  }
};

export interface AutonomousBriefInput {
  company: Company;
  employee: Employee;
  products: readonly Product[];
  assignment: Assignment;
  bets: readonly Bet[];
  employees: readonly Employee[];
  room: readonly TeamMessage[];
  /** Summaries of recent ships, newest last. */
  ships: readonly string[];
  /** Dead-lettered tasks worth a second look. */
  problems: readonly TaskIn<"dead">[];
  /** The company reads Stripe with a test-mode key while test money does not count. */
  stripeTestMode: boolean;
  nameOf: (id: string) => string;
}

export const autonomousBrief = (input: AutonomousBriefInput): TaskBrief => {
  const {
    company,
    employee,
    employees,
    products,
    assignment,
    bets,
    room,
    ships,
    problems,
    stripeTestMode,
    nameOf,
  } = input;

  const isLeader = isLead(company, employee);
  const { title, focus, lines } = assignmentBrief(assignment, { company, isLeader, products });

  const portfolio = products
    .map((p) => `- ${p.name} (${p.id}): ${p.description}${p === focus ? " ← this run" : ""}`)
    .join("\n");

  const roster =
    employees
      .map((e) => `${e.name} (${e.title})${company.leaderId === e.id ? " — lead" : ""}`)
      .join(", ") || "(just you)";

  const shipped = ships.map((s) => `- ${s}`).join("\n") || "(nothing shipped yet)";

  const failures =
    problems.map((t) => `- ${t.title} (last error: ${t.state.lastError})`).join("\n") || "(none)";

  const budget = budgetLine(company);

  const coordinate = isLeader
    ? `You LEAD the team. Your job is to coordinate: decide the most valuable next outcome, then either do one focused chunk yourself or break it up and hand pieces to teammates — use the delegate tool once for a single handoff, or several times to fan work out in parallel. Keep everyone moving and unblocked.
You also OWN headcount (hard cap ${company.maxAgents} seats, ${employees.length} filled): hire when the backlog demands a role you don't have (hire tool — give role, title, name, persona), release teammates whose role stopped pulling weight (release tool — their work is archived, not lost). Size the team to the budget: more people burn money faster. ${budget}`
    : `You're on the team${company.leaderId ? `, led by ${nameOf(company.leaderId)}` : ""}. Check the team room first with read_team_chat, pick up what your role should own, and execute it. If something is better owned by another role, hand it off with the delegate tool. ${budget}`;

  const description = [
    `You are operating autonomously to grow ${company.name}.`,
    `Mission: ${company.mission ?? "none given — the lead picks what to build"}`,
    `Business type: ${businessTypeById(company.businessType).label}.`,
    `Your role: ${employee.title}.`,
    `Your team: ${roster}.`,
    ``,
    `Products:`,
    portfolio,
    ``,
    ...lines,
    ``,
    `Bets (live first, then the latest verdicts):`,
    betLedger(bets),
    ``,
    `Recent team room:`,
    roomTranscript(room, nameOf),
    ``,
    `Recently shipped:`,
    shipped,
    ``,
    `Real numbers (what the founder sees; grow these):`,
    realNumbers(company, products, employee.lastRunMetrics, stripeTestMode),
    ``,
    `Recent failures to consider fixing or unblocking:`,
    failures,
    ``,
    coordinate,
    `Make it real: products should end up runnable, and when ready, deployed with the deploy tool (a step only a human can take, like posting from the founder's accounts or signing up for a service, goes to the founder as an ask_boss action).`,
    `When you finish, post a one-line update to the team room with message_team(text).`,
    `End with a short summary of exactly what you shipped and where it lives (files, URLs).`,
  ].join("\n");

  return { description, title };
};

export const runPreamble = (product: Product | null, company: Company, known: string) => {
  if (!product) {
    return `COMPANY-LEVEL WORK (not for one product). Working directory: ${company.workspaceDir}.\n\n${known}`;
  }

  return `PRODUCT: ${product.name} — ${product.description}\nWorking directory: ${product.workspaceDir}\nThe company workspace, shared across products, is at ${company.workspaceDir}.\n\n${known}`;
};

/**
 * What a run opening the next bet writes down first: the lesson of every bet `closed` since the lead
 * last did, or null when there is none. Told as the run starts, not as it is filed, so a bet that
 * closes while the proposal waits on the founder is in it.
 */
export const lessonsBrief = (closed: readonly Bet[]): string | null =>
  closed.length === 0
    ? null
    : [
        "BEFORE YOU OPEN THE NEXT BET, write down what the last ones taught. These have closed:",
        ...ledgerOrder(closed).map((bet) => `${betLine(bet)}\n  Believed: ${bet.hypothesis}`),
        "Add a line for each that has none yet at the top of lessons.md in the library: what was believed, what the number did, why, and what to do differently. Say so when nothing reached buyers, since then the idea is untested rather than wrong. Fold lines that say the same thing into one, and drop what a later bet disproved. The next bet should build on these lines, not repeat one.",
      ].join("\n");

const ROUTINE_NOTE = "\n\n(Recurring company routine — runs every ";

export const routineBrief = (r: Routine): TaskBrief => ({
  description: `${r.instruction}${ROUTINE_NOTE}${r.intervalHours}h.)`,
  title: r.name,
});

/**
 * What a wake for the company's events asks of the lead: what happened, in the words its source
 * reported, and to answer what calls for it. Unfunded like a routine, so it stays small.
 */
export const eventBrief = (events: readonly CompanyEvent[]): TaskBrief => ({
  description: [
    "THINGS HAPPENED THAT THE TEAM HAS NOT SEEN YET. Each line is what its source reported, newest last:",
    ...events.map((e) => `- ${e.text}`),
    "",
    "Answer what calls for an answer and nothing else: fix or delegate what broke, answer a buyer or a customer who wrote, note in the library what a sale or a message teaches about who buys. Nothing here is funded by a bet, so keep it to what these events need; work that could move a number belongs to a bet. If nothing calls for anything, say so and end the run.",
  ].join("\n"),
  title: `React: ${events.length === 1 ? (events[0]?.kind ?? "event") : `${events.length} events`}`,
});

export const founderPing = (text: string): TaskBrief => ({
  description: [
    "The founder pinged you in the team room:",
    `"${text}"`,
    "",
    "Read the room with read_team_chat for context, do what they're asking (or answer their question), and reply with message_team.",
  ].join("\n"),
  title: `Founder: ${text.slice(0, 48)}`,
});

const fenced = (text: string) => {
  const longest = Math.max(2, ...Array.from(text.matchAll(/`+/gu), ([run]) => run.length));
  const fence = "`".repeat(longest + 1);

  return [fence, text, fence];
};

const quoted = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

const askInWords = (ask: BlockedAsk) => {
  switch (ask.type) {
    case "question": {
      return ask.question;
    }

    case "action": {
      return [
        `a step only a human could take: ${ask.action}`,
        ask.instructions,
        ...(ask.draft === null ? [] : ["The draft they were handed:", ...fenced(ask.draft)]),
      ].join("\n");
    }

    case "approval": {
      return `permission to run \`${ask.command}\``;
    }

    case "integration": {
      return ask.integration === "stripe"
        ? `a Stripe key: ${ask.reason}`
        : `a ${INTEGRATION_LABELS[ask.integration]} connection: ${ask.reason}`;
    }

    default: {
      return unreachable(ask);
    }
  }
};

const continuationTitle = (askTitle: string) => `Continue: ${askTitle.slice(0, 60)}`;

/** Whoever runs it may not be who asked: a leaver's open asks pass to the lead. */
export const continuationBrief = (task: Task, ask: BlockedAsk, answer: string): TaskBrief => ({
  description: [
    "This task was waiting on the founder for:",
    quoted(askInWords(ask)),
    "",
    "The founder answered:",
    quoted(answer),
    "",
    `Continue the work with that answer. Original task: ${task.title}`,
    ...(task.description === null ? [] : ["", task.description]),
  ].join("\n"),
  title: continuationTitle(task.title),
});

export const integrationConnectedAnswer = (kind: IntegrationKind) =>
  kind === "stripe"
    ? "The founder saved a Stripe key — IdleBiz holds it and charges with it for you. Continue where you left off."
    : `${INTEGRATION_LABELS[kind]} is now connected — IdleBiz holds its key and uses it for you. Continue where you left off.`;

export const actionAnswer = (reply: ActionReply) => {
  if (reply.kind === "cant") {
    return `They could not: ${reply.reason}. Do not hand them the same step again: find another way, or carry on without it.`;
  }

  return reply.note === "" ? "Done." : `Done. They sent back: ${reply.note}`;
};

/** What the run reads once the founder decides `ask`: if signed, exactly what the sign-off covers. */
export const approvalAnswer = (approved: boolean, ask: { command: string }) => {
  if (!approved) {
    return "Not approved. Do not run it, and do not look for another way to achieve the same effect. Continue with the rest of the work.";
  }

  return [
    "Approved. The sign-off is for exactly this, character for character, in this task only — a reworded call is a different call and will be held again:",
    "",
    ...fenced(ask.command),
    "",
    "It covers one run of it. Anything else outward-facing needs a fresh approval.",
  ].join("\n");
};
