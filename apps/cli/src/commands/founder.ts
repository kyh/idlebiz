import { randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import type { Connecting, ConnectedService } from "@repo/domain/connections";
import type { ActivityEvent } from "@repo/domain/activity";
import { updateLine } from "@repo/domain/app-lines";
import type {
  ActionReply,
  BlockedAsk,
  Company,
  Employee,
  IntegrationKind,
  LoadSkip,
  RestingRunners,
  Task,
} from "@repo/domain/domain";
import { BUSINESS_TYPE_IDS, INTEGRATION_KINDS, missionFromPitch } from "@repo/domain/domain";
import { unreachable } from "@repo/domain/errors";
import { formatUsd, napLabel } from "@repo/domain/format";
import { BusinessTypeSchema } from "@repo/domain/hire";
import { shownKey } from "@repo/domain/hold-rules";
import { STRIPE_KEY_TROUBLE } from "@repo/domain/integrations";
import { RUNNER_IDS, RUNNER_NAMES } from "@repo/domain/runners";
import type { RunnerId } from "@repo/domain/runners";
import { defineCommand } from "citty";
import { z } from "zod";
import { appCommands } from "./founder-app.ts";
import { budgetOf, companyCommands, usageLine } from "./founder-company.ts";
import { PROCESS_IO, apiOf, confirmTyped, isOn, oneOf, requireTerminal } from "./founder-io.ts";
import type { Api, FounderIo } from "./founder-io.ts";

const budgetLine = (company: Company) => {
  const revenue =
    company.revenueUsd === null ? "no revenue source" : `${formatUsd(company.revenueUsd)} revenue`;

  return `${usageLine(company)} · ${revenue} · ${company.ships} shipped`;
};

const indented = (text: string) => text.replaceAll("\n", "\n  ");

const askLine = (ask: BlockedAsk) => {
  switch (ask.type) {
    case "approval": {
      return `sign off (${ask.rule}): ${shownKey(ask.command)}`;
    }

    case "question": {
      return `question: ${ask.question}`;
    }

    case "action": {
      const draft = ask.draft === null ? "" : `\ndraft:\n${ask.draft}`;

      return `your step: ${ask.action}\n${ask.instructions}${draft}`;
    }

    case "integration": {
      return `connect ${ask.integration}: ${ask.reason}`;
    }

    default: {
      return unreachable(ask);
    }
  }
};

const waitsOnFounder = (task: Task) => task.state.kind === "blocked" || task.state.kind === "dead";

const counts = (tasks: readonly Task[]) => {
  const by = new Map<string, number>();

  for (const task of tasks) {
    by.set(task.state.kind, (by.get(task.state.kind) ?? 0) + 1);
  }

  return [...by].map(([kind, n]) => `${n} ${kind}`).join(", ");
};

const signedOutLines = (
  { ok, signedOut }: { ok: boolean; signedOut: readonly RunnerId[] },
  employees: readonly Employee[],
) => {
  if (!ok) {
    return ["No Claude Code or Codex is signed in, so nobody works: idlebiz login"];
  }

  const waiting = employees.filter((e) => signedOut.includes(e.runner));
  const runners = [...new Set(waiting.map((e) => RUNNER_NAMES[e.runner]))];

  return runners.map((name) => `${name} is signed out, and its employees wait: idlebiz login`);
};

const restingLines = (resting: RestingRunners) =>
  RUNNER_IDS.flatMap((id) => {
    const until = resting[id];

    return until === undefined ? [] : [`${RUNNER_NAMES[id]}: ${napLabel(until)}`];
  });

const skippedLines = (skipped: readonly LoadSkip[]) =>
  skipped.map(({ error, path }) => `Skipped at boot: ${path}: ${error}`);

const status = async (io: FounderIo) => {
  const api = apiOf(io);
  const [company, { skipped }] = await Promise.all([api.company.get(), api.save.report()]);

  if (company === null) {
    for (const line of skippedLines(skipped)) {
      io.out(line);
    }

    io.out(
      skipped.some((skip) => skip.kind === "company")
        ? "The save can't be read: fix or move what boot skipped, or update IdleBiz if a newer one wrote it."
        : "No company yet: idlebiz found --name <name> --idea <what to build>",
    );

    return;
  }

  const [tasks, { connected }, email, printful, whop, stripe, auth, resting, employees, update] =
    await Promise.all([
      api.tasks.list({}),
      api.connections.status(),
      api.email.status(),
      api.printful.tokenStatus(),
      api.whop.keyStatus(),
      api.stripe.keyStatus(),
      api.agents.hasAuth(),
      api.agents.resting(),
      api.employees.list(),
      api.app.update(),
    ]);

  const waits = tasks.filter(waitsOnFounder).length;

  const ready = {
    email: email.state === "set",
    neon: connected.includes("neon"),
    printful: printful.state === "set",
    stripe: connected.includes("stripe"),
    vercel: connected.includes("vercel"),
    whop: whop.state === "set",
  } satisfies Record<IntegrationKind, boolean>;

  const accounts = INTEGRATION_KINDS.map((kind) => `${kind} ${ready[kind] ? "✓" : "✗"}`);

  io.out(
    `${company.name} · ${company.businessType} · autopilot ${company.autopilot ? "on" : "off"}`,
  );
  io.out(budgetLine(company));
  io.out(`Work: ${tasks.length === 0 ? "none open" : counts(tasks)}`);
  io.out(`Accounts: ${accounts.join("  ")}`);

  const troubles = [
    ...signedOutLines(auth, employees),
    ...restingLines(resting),
    ...(stripe.state === "refused" || stripe.state === "no-invoices"
      ? [STRIPE_KEY_TROUBLE[stripe.state]]
      : []),
    ...(whop.state === "refused"
      ? ["Whop turned its key away, so its sales go unread: idlebiz connect whop"]
      : []),
    ...skippedLines(skipped),
    ...(update.kind === "available" ? [`${updateLine(update)} idlebiz update --install`] : []),
  ];

  for (const line of troubles) {
    io.out(line);
  }

  io.out(waits === 0 ? "Nothing waits on you." : `${waits} wait on you: idlebiz inbox`);
};

const inbox = async (io: FounderIo) => {
  const waiting = await apiOf(io).tasks.list({ status: ["blocked", "dead"] });

  if (waiting.length === 0) {
    io.out("Nothing waits on you.");

    return;
  }

  for (const task of waiting) {
    if (task.state.kind === "blocked") {
      io.out(`${task.id}  ${task.title}\n  ${indented(askLine(task.state.ask))}`);
    } else if (task.state.kind === "dead") {
      io.out(`${task.id}  ${task.title}\n  stuck: ${indented(task.state.lastError)}`);
    }
  }
};

const heldApproval = async (api: Api, taskId: string) => {
  const blocked = await api.tasks.list({ status: ["blocked"] });
  const task = blocked.find((t) => t.id === taskId);

  if (task?.state.kind !== "blocked" || task.state.ask.type !== "approval") {
    throw new Error(`no sign-off waits on ${taskId}: idlebiz inbox lists what does`);
  }

  return { ask: task.state.ask, task };
};

const approve = async (io: FounderIo, taskId: string) => {
  const api = apiOf(io);
  const { ask, task } = await heldApproval(api, taskId);

  requireTerminal(io, "a sign-off", "approve it in IdleBiz's window");
  io.out(`${task.title}\n  ${askLine(ask)}`);
  await confirmTyped(io, { consequence: "sign off", refused: "not signed off", word: "approve" });
  await api.tasks.resolveApproval({ approved: true, taskId });
  io.out("Signed off.");
};

const deny = async (io: FounderIo, taskId: string) => {
  const api = apiOf(io);
  await heldApproval(api, taskId);
  await api.tasks.resolveApproval({ approved: false, taskId });
  io.out("Refused.");
};

const answer = async (io: FounderIo, taskId: string, reply: string) => {
  const task = await apiOf(io).tasks.answer({ answer: reply, taskId });
  io.out(`Answered: ${task.title}`);
};

const resolveStep = async (io: FounderIo, taskId: string, reply: ActionReply) => {
  await apiOf(io).tasks.resolveAction({ reply, taskId });
  io.out(reply.kind === "done" ? "Told them it's done." : "Told them you can't.");
};

const retry = async (io: FounderIo, taskId: string) => {
  const api = apiOf(io);
  const stuck = await api.tasks.list({ status: ["dead"] });
  const task = stuck.find((t) => t.id === taskId);

  if (task === undefined) {
    throw new Error(`${taskId} is not stuck: idlebiz inbox lists what is`);
  }

  if (task.assigneeId === null) {
    throw new Error(`nobody holds ${taskId}, so nobody can retry it`);
  }

  await api.tasks.assign({ employeeId: task.assigneeId, taskId });
  io.out(`Retrying: ${task.title}`);
};

const secretOf = async (io: FounderIo, kind: "printful" | "whop") => {
  const typed = io.terminal ? await io.ask(`Paste the ${kind} key: `, true) : await io.stdin();
  const key = typed.trim();

  if (key === "") {
    throw new Error(`no ${kind} key: paste it at the prompt, or pipe it in`);
  }

  return key;
};

const approvalLine = ({ at, code, url }: Extract<Connecting, { kind: "approval" }>) =>
  `Approve it at ${at}, in your browser: ${url}${code === null ? "" : `\nIts page must show the code ${code}.`}`;

const CHECK_MS = 1000;

const connectAccount = async (io: FounderIo, api: Api, service: ConnectedService) => {
  await api.connections.connect({ service });
  io.out(`Connecting ${service}…`);
  let shown = "";

  for (;;) {
    const { connecting } = await api.connections.status();

    switch (connecting.kind) {
      case "idle": {
        return;
      }

      case "failed": {
        throw new Error(`${service} was not connected: ${connecting.reason}`);
      }

      case "approval": {
        const line = approvalLine(connecting);

        if (line !== shown) {
          shown = line;
          io.out(line);
        }

        break;
      }

      case "finishing":
      case "preparing": {
        break;
      }

      default: {
        return unreachable(connecting);
      }
    }

    await sleep(CHECK_MS);
  }
};

const connectEmail = async (
  io: FounderIo,
  api: Api,
  { from, inbox: writtenTo }: { from: string | undefined; inbox: string | undefined },
) => {
  if (from === undefined) {
    throw new Error("email needs --from, the address the company mails as");
  }

  const { connected } = await api.connections.status();

  if (!connected.includes("email")) {
    await connectAccount(io, api, "email");
  }

  await api.email.save({ from, inbox: writtenTo ?? null });
};

const connect = async (
  io: FounderIo,
  kind: IntegrationKind,
  email: { from: string | undefined; inbox: string | undefined },
) => {
  const api = apiOf(io);

  switch (kind) {
    case "neon":
    case "stripe":
    case "vercel": {
      await connectAccount(io, api, kind);
      break;
    }

    case "email": {
      await connectEmail(io, api, email);
      break;
    }

    case "printful": {
      await api.printful.saveToken({ token: await secretOf(io, kind) });
      break;
    }

    case "whop": {
      await api.whop.saveKey({ key: await secretOf(io, kind) });
      break;
    }

    default: {
      return unreachable(kind);
    }
  }

  io.out(`Connected ${kind}.`);
};

const DISCONNECTABLE = ["email", "printful", "stripe", "whop"] as const;

const disconnect = async (io: FounderIo, typed: string) => {
  const api = apiOf(io);
  const kind = oneOf(DISCONNECTABLE, typed);

  switch (kind) {
    case "email": {
      await api.email.remove();
      break;
    }

    case "printful": {
      await api.printful.removeToken();
      break;
    }

    case "stripe": {
      await api.stripe.removeKey();
      break;
    }

    case "whop": {
      await api.whop.removeKey();
      break;
    }

    default: {
      return unreachable(kind);
    }
  }

  io.out(`IdleBiz let go of ${kind}.`);
};

const autopilot = async (io: FounderIo, on: boolean) => {
  await apiOf(io).company.setAutopilot({ running: on });
  io.out(`Autopilot ${on ? "on" : "off"}.`);
};

const tell = async (io: FounderIo, said: string) => {
  await apiOf(io).team.post({ text: said });
  io.out("Told the team.");
};

const Said = z.object({ message: z.string() });

const eventLine = (event: ActivityEvent) => {
  const at = new Date(event.createdAt).toTimeString().slice(0, 8);
  const said = Said.safeParse(event);

  return `${at}  ${event.kind}${said.success ? `  ${said.data.message}` : ""}`;
};

const watch = async (io: FounderIo) => {
  const events = await apiOf(io).events();

  for await (const event of events) {
    if (event.name === "activity") {
      io.out(eventLine(event.data));
    }
  }
};

const found = async (
  io: FounderIo,
  input: {
    name: string;
    idea: string | undefined;
    background: string | undefined;
    kind: string;
    founder: string;
    budget: string;
  },
) => {
  const api = apiOf(io);
  const businessType = BusinessTypeSchema.parse(input.kind);
  const mission = missionFromPitch(input.idea ?? "");
  const background = input.background?.trim() ?? "";
  io.out("Casting the team (one run on your CLI)…");
  const hires = await api.onboarding.hires({ businessType, companyName: input.name, mission });

  const company = await api.onboarding.found({
    background: background === "" ? null : background,
    budget: budgetOf(input.budget),
    businessType,
    founderName: input.founder,
    founderSpriteSeed: randomBytes(8).toString("hex"),
    hires,
    mission,
    name: input.name,
  });

  io.out(`Founded ${company.name} with ${hires.map((h) => `${h.name} (${h.title})`).join(", ")}.`);
  io.out("Next: idlebiz connect vercel, then stripe, email, neon.");
};

const taskArg = {
  description: "The task's id, as idlebiz inbox lists it",
  required: true,
  type: "positional",
} as const;

/**
 * The founder's verbs, for the program's command list: each calls the IdleBiz running on the save,
 * as its window does. A verb's positional arguments are typed in the order they are listed.
 */
export const founderCommands = (io: FounderIo = PROCESS_IO) => ({
  ...companyCommands(io),
  ...appCommands(io),
  answer: defineCommand({
    args: {
      task: taskArg,
      reply: { description: "Your answer", required: true, type: "positional" },
    },
    meta: { description: "Answer a question an employee asked you", name: "answer" },
    run: ({ args }) => answer(io, args.task, args.reply),
  }),
  approve: defineCommand({
    args: { task: taskArg },
    meta: {
      description: "Sign off on a held step, typing a confirmation at a terminal",
      name: "approve",
    },
    run: ({ args }) => approve(io, args.task),
  }),
  autopilot: defineCommand({
    args: { on: { description: "on or off", required: true, type: "positional" } },
    meta: { description: "Turn autopilot on or off", name: "autopilot" },
    run: ({ args }) => autopilot(io, isOn(args.on)),
  }),
  cant: defineCommand({
    args: {
      task: taskArg,
      reason: { description: "Why you can't", required: true, type: "positional" },
    },
    meta: { description: "Say you can't take a step only you could, and why", name: "cant" },
    run: ({ args }) => resolveStep(io, args.task, { kind: "cant", reason: args.reason }),
  }),
  connect: defineCommand({
    args: {
      from: { description: "email: the address the company mails as", type: "string" },
      inbox: { description: "email: where customers write, if Resend receives it", type: "string" },
      kind: { description: INTEGRATION_KINDS.join(", "), required: true, type: "positional" },
    },
    meta: {
      description:
        "Connect an account: approve it in your browser, or paste a printful or whop key",
      name: "connect",
    },
    run: ({ args }) =>
      connect(io, oneOf(INTEGRATION_KINDS, args.kind), {
        from: args.from,
        inbox: args.inbox,
      }),
  }),
  deny: defineCommand({
    args: { task: taskArg },
    meta: { description: "Refuse a held step", name: "deny" },
    run: ({ args }) => deny(io, args.task),
  }),
  disconnect: defineCommand({
    args: {
      kind: { description: DISCONNECTABLE.join(", "), required: true, type: "positional" },
    },
    meta: { description: "Have IdleBiz let go of an account's key", name: "disconnect" },
    run: ({ args }) => disconnect(io, args.kind),
  }),
  done: defineCommand({
    args: {
      task: taskArg,
      note: {
        default: "",
        description: "What it asked you to send back, never a key IdleBiz holds",
        required: false,
        type: "positional",
      },
    },
    meta: { description: "Say you took a step only you could", name: "done" },
    run: ({ args }) => resolveStep(io, args.task, { kind: "done", note: args.note }),
  }),
  found: defineCommand({
    args: {
      background: {
        description: "Who you can already reach, your accounts and what you know well",
        type: "string",
      },
      budget: {
        default: "none",
        description: "A cap in USD at API prices, or none",
        type: "string",
      },
      founder: { default: userInfo().username, description: "Your name", type: "string" },
      idea: { description: "What to build; leave it to the team if unset", type: "string" },
      kind: { default: "software", description: BUSINESS_TYPE_IDS.join(", "), type: "string" },
      name: { description: "The company's name", required: true, type: "string" },
    },
    meta: { description: "Found a company, its team cast by a run on your CLI", name: "found" },
    run: ({ args }) => found(io, args),
  }),
  inbox: defineCommand({
    meta: {
      description: "What waits on you: sign-offs, questions, steps, keys, stuck tasks",
      name: "inbox",
    },
    run: () => inbox(io),
  }),
  retry: defineCommand({
    args: { task: taskArg },
    meta: { description: "Run a stuck task again", name: "retry" },
    run: ({ args }) => retry(io, args.task),
  }),
  status: defineCommand({
    meta: { description: "The company at a glance", name: "status" },
    run: () => status(io),
  }),
  tell: defineCommand({
    args: { text: { description: "What to tell the team", required: true, type: "positional" } },
    meta: { description: "Post to #team as the founder, which wakes the lead", name: "tell" },
    run: ({ args }) => tell(io, args.text),
  }),
  watch: defineCommand({
    meta: { description: "Follow what happens in the office until Ctrl-C", name: "watch" },
    run: () => watch(io),
  }),
});
