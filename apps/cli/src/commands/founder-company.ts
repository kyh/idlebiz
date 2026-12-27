import type { Budget, Company, Employee, Product, TeamMessage } from "@repo/domain/domain";
import { MAX_AGENTS, MaxAgentsSchema, isLead } from "@repo/domain/domain";
import { betGoal, betMoney, betProgress, betVerdict, ledgerOrder } from "@repo/domain/bets";
import type { Bet } from "@repo/domain/bets";
import type { Contact } from "@repo/domain/contacts";
import { formatDate, formatUsd, plural } from "@repo/domain/format";
import { HOLD_RULE_IDS, describeRule, standingRisk } from "@repo/domain/hold-rules";
import type { ProductStatus } from "@repo/domain/integrations";
import { deploymentOf, productStateOf } from "@repo/domain/product-state";
import { defineCommand } from "citty";
import { apiOf, confirmTyped, isOn, oneOf, requireTerminal } from "./founder-io.ts";
import type { FounderIo } from "./founder-io.ts";

const nameOf = (employees: readonly Employee[], id: string | null, fallback: string) =>
  employees.find((e) => e.id === id)?.name ?? fallback;

const known = (bits: readonly (string | null)[]) => bits.filter((bit) => bit !== null).join(" · ");

const betLines = (bet: Bet) => {
  const counted =
    bet.claim.metric === "users"
      ? `counts visitors landing on ${bet.claim.landingPath}`
      : `counts USD payments made for bet ${bet.id}`;

  return [
    `${bet.id}  ${bet.title} · ${bet.state.kind} · on ${bet.productId}`,
    `  ${bet.hypothesis}`,
    `  ${betGoal(bet)} (${betProgress(bet)}) · ${betMoney(bet)} · ${betVerdict(bet)}`,
    `  ${counted}`,
  ].join("\n");
};

const bets = async (io: FounderIo) => {
  const ledger = await apiOf(io).bets.list();

  if (ledger.length === 0) {
    io.out("No bets yet: with autopilot on, the lead opens the first one.");

    return;
  }

  for (const bet of ledgerOrder(ledger)) {
    io.out(betLines(bet));
  }
};

const endBet = async (io: FounderIo, betId: string, reason: string) => {
  const bet = await apiOf(io).bets.kill({ betId, reason });
  io.out(`Killed the bet: ${bet.title}`);
};

const productLines = (product: Product, status: ProductStatus) => {
  const where = deploymentOf(status)?.url ?? status.entry;

  const numbers = known([
    `${product.ships} shipped`,
    product.users === null ? null : `${product.users} users`,
    product.revenueUsd === null ? null : formatUsd(product.revenueUsd),
    where,
  ]);

  return [
    `${product.id}  ${product.name} · ${productStateOf(status)}`,
    `  ${product.description}`,
    `  ${numbers}`,
    `  ${product.workspaceDir}`,
  ].join("\n");
};

const products = async (io: FounderIo) => {
  const api = apiOf(io);
  const list = await api.products.list();

  const lines = await Promise.all(
    list.map(async (p) => productLines(p, await api.products.status({ productId: p.id }))),
  );

  for (const line of lines) {
    io.out(line);
  }
};

const newProduct = async (io: FounderIo, name: string, description: string) => {
  const product = await apiOf(io).products.create({ description, name });
  io.out(`Started ${product.name}: ${product.id}`);
};

const retireProduct = async (io: FounderIo, productId: string, reason: string) => {
  const api = apiOf(io);
  requireTerminal(io, "retiring a product", "retire it in IdleBiz's window, under Products");
  await confirmTyped(io, {
    consequence:
      "archive it, switch off its payment links, stop its subscriptions renewing and kill its bets",
    refused: "not retired",
    word: productId,
  });
  const product = await api.products.kill({ productId, reason });
  io.out(`Retired ${product.name}.`);
};

const ships = async (io: FounderIo) => {
  const api = apiOf(io);
  const [log, employees] = await Promise.all([api.tasks.shipped(), api.employees.list()]);

  if (log.length === 0) {
    io.out("Nothing shipped yet.");
  }

  for (const ship of log) {
    const by = nameOf(employees, ship.assigneeId, "team");
    const on = ship.productId === null ? "" : ` · ${ship.productId}`;
    const summary = ship.summary.trim().replaceAll("\n", "\n  ");
    io.out(`${formatDate(ship.completedAt)}  ${ship.title} · ${by}${on}\n  ${summary}`);
  }
};

/** A budget as typed: a cap in USD, or none. */
export const budgetOf = (cap: string): Budget => {
  if (cap === "none") {
    return { mode: "infinite" };
  }

  const capUsd = Number(cap);

  if (cap.trim() === "" || !Number.isFinite(capUsd) || capUsd < 0) {
    throw new Error(`a budget is a cap in USD, like 25, or none, not "${cap}"`);
  }

  return { capUsd, mode: "capped" };
};

/** What the office used of its budget, at API prices. */
export const usageLine = (company: Company) =>
  company.budget.mode === "capped"
    ? `${formatUsd(company.spentUsd)} of ${formatUsd(company.budget.capUsd)} used`
    : `${formatUsd(company.spentUsd)} used, no cap`;

const companyOf = async (io: FounderIo) => {
  const company = await apiOf(io).company.get();

  if (company === null) {
    throw new Error("no company yet: idlebiz found --name <name>");
  }

  return company;
};

const budget = async (io: FounderIo, cap: string | undefined, reset: boolean) => {
  if (cap !== undefined) {
    await apiOf(io).company.setBudget({ budget: budgetOf(cap) });
  }

  if (reset) {
    await apiOf(io).company.resetSpend();
  }

  io.out(`${usageLine(await companyOf(io))}, at API prices`);
};

const employees = async (io: FounderIo) => {
  const [company, team] = await Promise.all([companyOf(io), apiOf(io).employees.list()]);

  for (const emp of team) {
    const lead = isLead(company, emp) ? ", the lead" : "";
    io.out(`${emp.id}  ${emp.name} · ${emp.title || emp.role}${lead} · ${emp.status}`);
  }

  io.out(`${plural(team.length, "employee")}, ${company.maxAgents} at most`);
};

const direct = async (io: FounderIo, employeeId: string, instruction: string) => {
  await apiOf(io).employees.direct({ employeeId, instruction });
  io.out(`Told ${employeeId}.`);
};

const teamSize = async (io: FounderIo, typed: string) => {
  const maxAgents = MaxAgentsSchema.safeParse(Number(typed));

  if (!maxAgents.success) {
    throw new Error(`a team size is a whole number from 1 to ${MAX_AGENTS}, not "${typed}"`);
  }

  const company = await apiOf(io).company.setMaxAgents({ maxAgents: maxAgents.data });
  io.out(`The lead may hire up to ${company.maxAgents}.`);
};

const standingSignOff = async (
  io: FounderIo,
  typedRule: string | undefined,
  typed: string | undefined,
) => {
  if (typedRule === undefined) {
    const { standingSignOffs } = await companyOf(io);

    for (const rule of HOLD_RULE_IDS) {
      io.out(`${rule} ${standingSignOffs.includes(rule) ? "on" : "off"}: ${describeRule(rule)}`);
    }

    return;
  }

  const rule = oneOf(HOLD_RULE_IDS, typedRule);
  const on = isOn(typed ?? "");

  if (on) {
    requireTerminal(io, "a standing sign-off", "turn it on in IdleBiz's window, under Settings");
    io.out(`${describeRule(rule)}\n  ${standingRisk(rule)}`);
    await confirmTyped(io, {
      consequence: `sign off on every ${rule} step in advance, any waiting now among them`,
      refused: "not signed off",
      word: "approve",
    });
  }

  await apiOf(io).company.setStandingSignOff({ on, rule });
  io.out(on ? `Every ${rule} step is signed off in advance.` : `Each ${rule} step waits on you.`);
};

const library = async (io: FounderIo, file: string | undefined) => {
  const api = apiOf(io);

  if (file !== undefined) {
    const read = await api.library.read({ path: file });

    if (read === null) {
      throw new Error(`${file} can't be shown: idlebiz library lists the files`);
    }

    io.out(read.cut ? `${read.text}\n…` : read.text);

    return;
  }

  const { entries, plan } = await api.library.view();
  io.out(
    plan === null ? "No plan yet: the lead writes it" : `Plan: ${plan.done}/${plan.total} done`,
  );

  for (const entry of entries) {
    io.out(`${entry.path}  ${formatDate(entry.updatedAt)}`);
  }
};

const note = async (io: FounderIo, title: string, typed: string | undefined) => {
  if (typed === undefined && io.terminal) {
    throw new Error("no note: give its text after the title, or pipe it in");
  }

  const text = typed ?? (await io.stdin());
  const added = await apiOf(io).library.addNote({ text, title });
  io.out(`Added ${added.path} to the library.`);
};

const contactLine = ({ email, name, notes, product, touches }: Contact) => {
  const dealings = known([
    touches.bought > 0 ? `bought ${touches.bought}${product === null ? "" : ` ${product}`}` : null,
    touches.wrote > 0 ? `wrote ${touches.wrote}` : null,
    touches.mailed > 0 ? `mailed ${touches.mailed}` : null,
  ]);

  const latest = notes.at(-1);
  const who = name === null ? email : `${name} · ${email}`;

  return `${who}  ${dealings}${latest === undefined ? "" : `\n  ${latest.text}`}`;
};

const contacts = async (io: FounderIo) => {
  const people = await apiOf(io).contacts.list();

  if (people.length === 0) {
    io.out("Nobody yet: people appear once they write in, are mailed or pay.");
  }

  for (const person of people) {
    io.out(contactLine(person));
  }
};

const chatLine = ({ from, text }: TeamMessage, team: readonly Employee[]) => {
  if (from.kind === "office") {
    return text;
  }

  const who = from.kind === "founder" ? "you" : nameOf(team, from.id, "former teammate");

  return `${who}: ${text}`;
};

const chat = async (io: FounderIo) => {
  const api = apiOf(io);
  const [room, team] = await Promise.all([api.team.messages({}), api.employees.list()]);

  if (room.length === 0) {
    io.out("Quiet so far.");
  }

  for (const message of room) {
    io.out(chatLine(message, team));
  }
};

/** The founder's verbs on the company's work, money and people, for the program's command list. */
export const companyCommands = (io: FounderIo) => ({
  bets: defineCommand({
    meta: { description: "The bets, live ones first, then verdicts", name: "bets" },
    run: () => bets(io),
  }),
  budget: defineCommand({
    args: {
      cap: {
        description: "A cap in USD at API prices, or none",
        required: false,
        type: "positional",
      },
      reset: { description: "Start the usage meter again from zero", type: "boolean" },
    },
    meta: { description: "What the office used, and its cap", name: "budget" },
    run: ({ args }) => budget(io, args.cap, args.reset === true),
  }),
  chat: defineCommand({
    meta: { description: "The latest of #team, the team's room", name: "chat" },
    run: () => chat(io),
  }),
  contacts: defineCommand({
    meta: { description: "Who the company has dealt with", name: "contacts" },
    run: () => contacts(io),
  }),
  direct: defineCommand({
    args: {
      employee: {
        description: "The employee's id, as idlebiz employees lists it",
        required: true,
        type: "positional",
      },
      instruction: { description: "What they should do", required: true, type: "positional" },
    },
    meta: { description: "Give one employee work", name: "direct" },
    run: ({ args }) => direct(io, args.employee, args.instruction),
  }),
  employees: defineCommand({
    meta: { description: "Who works here, and who is mid-run", name: "employees" },
    run: () => employees(io),
  }),
  "end-bet": defineCommand({
    args: {
      bet: {
        description: "The bet's id, as idlebiz bets lists it",
        required: true,
        type: "positional",
      },
      reason: { default: "the founder called it", description: "Why", type: "string" },
    },
    meta: { description: "Kill a live bet", name: "end-bet" },
    run: ({ args }) => endBet(io, args.bet, args.reason),
  }),
  library: defineCommand({
    args: { file: { description: "A file to read", required: false, type: "positional" } },
    meta: { description: "The plan's progress and what the team wrote down", name: "library" },
    run: ({ args }) => library(io, args.file),
  }),
  "new-product": defineCommand({
    args: {
      name: { description: "Its name", required: true, type: "positional" },
      description: { description: "What it is, in a line", required: true, type: "positional" },
    },
    meta: { description: "Start a product", name: "new-product" },
    run: ({ args }) => newProduct(io, args.name, args.description),
  }),
  note: defineCommand({
    args: {
      title: { description: "Its title", required: true, type: "positional" },
      text: { description: "The note; piped in if unset", required: false, type: "positional" },
    },
    meta: { description: "Add a note to the library, which the team reads", name: "note" },
    run: ({ args }) => note(io, args.title, args.text),
  }),
  products: defineCommand({
    meta: { description: "The products: where each stands and is served", name: "products" },
    run: () => products(io),
  }),
  "retire-product": defineCommand({
    args: {
      product: {
        description: "The product's id, as idlebiz products lists it",
        required: true,
        type: "positional",
      },
      reason: { default: "the founder retired it", description: "Why", type: "string" },
    },
    meta: { description: "Retire a product, typing its id at a terminal", name: "retire-product" },
    run: ({ args }) => retireProduct(io, args.product, args.reason),
  }),
  ships: defineCommand({
    meta: { description: "The shipping log", name: "ships" },
    run: () => ships(io),
  }),
  "standing-sign-off": defineCommand({
    args: {
      rule: { description: HOLD_RULE_IDS.join(", "), required: false, type: "positional" },
      on: { description: "on or off", required: false, type: "positional" },
    },
    meta: {
      description: "Sign off on a rule's steps in advance, confirmed at a terminal, or stop",
      name: "standing-sign-off",
    },
    run: ({ args }) => standingSignOff(io, args.rule, args.on),
  }),
  "team-size": defineCommand({
    args: { most: { description: `1 to ${MAX_AGENTS}`, required: true, type: "positional" } },
    meta: { description: "Cap how many the lead may employ", name: "team-size" },
    run: ({ args }) => teamSize(io, args.most),
  }),
});
