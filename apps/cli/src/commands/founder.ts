import { randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import type { Contract } from "@repo/contract/contract";
import { RPC_PREFIX } from "@repo/contract/routes";
import type { Connecting, ConnectedService } from "@repo/domain/connections";
import type { ActivityEvent } from "@repo/domain/activity";
import type { BlockedAsk, Company, IntegrationKind, Task } from "@repo/domain/domain";
import {
  BUSINESS_TYPE_IDS,
  BudgetSchema,
  INTEGRATION_KINDS,
  missionFromPitch,
} from "@repo/domain/domain";
import { unreachable } from "@repo/domain/errors";
import { BusinessTypeSchema } from "@repo/domain/hire";
import { defineCommand } from "citty";
import { z } from "zod";
import { inheritedEnv } from "../env.ts";
import { readFounderDoor } from "../server/page/founder-door.ts";
import { launchRoot } from "../server/paths.ts";

/** What a founder's command reads and writes: the env naming the save, a terminal if one is there. */
export interface FounderIo {
  env: NodeJS.ProcessEnv;
  /** Whether a person is at a terminal: stdin and stderr both one. */
  terminal: boolean;
  /** Asks the person at the terminal, the answer unshown when `hidden`. */
  ask: (prompt: string, hidden: boolean) => Promise<string>;
  /** Everything piped in. */
  stdin: () => Promise<string>;
  out: (line: string) => void;
}

const muted = () =>
  new Writable({
    write: (_chunk, _encoding, done) => {
      done();
    },
  });

const askAtTerminal = async (prompt: string, hidden: boolean) => {
  process.stderr.write(prompt);

  const lines = createInterface({
    input: process.stdin,
    output: hidden ? muted() : process.stderr,
    terminal: true,
  });

  try {
    return await lines.question("");
  } finally {
    lines.close();

    if (hidden) {
      process.stderr.write("\n");
    }
  }
};

const PROCESS_IO: FounderIo = {
  ask: askAtTerminal,
  env: inheritedEnv(),
  out: (line) => process.stdout.write(`${line}\n`),
  stdin: () => text(process.stdin),
  terminal: process.stdin.isTTY && process.stderr.isTTY,
};

type Api = ContractRouterClient<Contract>;

const apiOf = (io: FounderIo) => {
  const root = launchRoot(io.env);
  const door = readFounderDoor(root);

  if (door === null) {
    throw new Error(
      `no IdleBiz is running on ${root}: open IdleBiz first (IDLEBIZ_ROOT_DIR names another save)`,
    );
  }

  const api: Api = createORPCClient(
    new RPCLink({
      headers: { authorization: `Bearer ${door.token}` },
      origin: door.origin,
      url: RPC_PREFIX,
    }),
  );

  return api;
};

const usd = (value: number) => `$${value.toFixed(2)}`;

const budgetLine = (company: Company) => {
  const spent =
    company.budget.mode === "capped"
      ? `${usd(company.spentUsd)} of ${usd(company.budget.capUsd)} used`
      : `${usd(company.spentUsd)} used, no cap`;

  const revenue =
    company.revenueUsd === null ? "no revenue source" : `${usd(company.revenueUsd)} revenue`;

  return `${spent} · ${revenue} · ${company.ships} shipped`;
};

const askLine = (ask: BlockedAsk) => {
  switch (ask.type) {
    case "approval": {
      return `sign off (${ask.rule}): ${ask.command}`;
    }

    case "question": {
      return `question: ${ask.question}`;
    }

    case "action": {
      return `your step: ${ask.action}`;
    }

    case "integration": {
      return `connect ${ask.integration}: ${ask.reason}`;
    }

    default: {
      return unreachable(ask);
    }
  }
};

const waitingOn = (tasks: readonly Task[]) =>
  tasks.flatMap((task) => (task.state.kind === "blocked" ? [{ ask: task.state.ask, task }] : []));

const counts = (tasks: readonly Task[]) => {
  const by = new Map<string, number>();

  for (const task of tasks) {
    by.set(task.state.kind, (by.get(task.state.kind) ?? 0) + 1);
  }

  return [...by].map(([kind, n]) => `${n} ${kind}`).join(", ");
};

const status = async (io: FounderIo) => {
  const api = apiOf(io);
  const company = await api.company.get();

  if (company === null) {
    io.out("No company yet: idlebiz found --name <name> --idea <what to build>");

    return;
  }

  const [tasks, { connected }, email, printful, whop] = await Promise.all([
    api.tasks.list({}),
    api.connections.status(),
    api.email.status(),
    api.printful.tokenStatus(),
    api.whop.keyStatus(),
  ]);

  const held = waitingOn(tasks);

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
  io.out(held.length === 0 ? "Nothing waits on you." : `${held.length} wait on you: idlebiz inbox`);
};

const inbox = async (io: FounderIo) => {
  const blocked = await apiOf(io).tasks.list({ status: ["blocked"] });
  const held = waitingOn(blocked);

  if (held.length === 0) {
    io.out("Nothing waits on you.");

    return;
  }

  for (const { ask, task } of held) {
    io.out(`${task.id}  ${task.title}\n  ${askLine(ask)}`);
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

const CONFIRM = "approve";

const approve = async (io: FounderIo, taskId: string) => {
  const api = apiOf(io);
  const { ask, task } = await heldApproval(api, taskId);

  if (!io.terminal) {
    throw new Error(
      "a sign-off needs you at a terminal, and this has none (an agent's shell never does): approve it in IdleBiz's window",
    );
  }

  io.out(`${task.title}\n  ${askLine(ask)}`);
  const typed = await io.ask(`Type "${CONFIRM}" to sign off: `, false);

  if (typed.trim() !== CONFIRM) {
    throw new Error("not signed off");
  }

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

const BudgetArg = z
  .string()
  .transform((cap) =>
    cap === "none" ? { mode: "infinite" } : { capUsd: Number(cap), mode: "capped" },
  )
  .pipe(BudgetSchema);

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
    budget: BudgetArg.parse(input.budget),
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

/** The founder's verbs: each calls the IdleBiz running on the save, as its window does. */
export const founderVerbs = {
  answer,
  approve,
  autopilot,
  connect,
  deny,
  found,
  inbox,
  status,
  tell,
  watch,
};

const taskArg = {
  description: "The held task's id, as idlebiz inbox lists it",
  required: true,
  type: "positional",
} as const;

/** The founder's verbs, for the program's command list. */
export const founderCommands = () => ({
  answer: defineCommand({
    args: {
      reply: { description: "Your answer", required: true, type: "positional" },
      task: taskArg,
    },
    meta: { description: "Answer a question an employee asked you", name: "answer" },
    run: ({ args }) => answer(PROCESS_IO, args.task, args.reply),
  }),
  approve: defineCommand({
    args: { task: taskArg },
    meta: {
      description: "Sign off on a held step, typing a confirmation at a terminal",
      name: "approve",
    },
    run: ({ args }) => approve(PROCESS_IO, args.task),
  }),
  autopilot: defineCommand({
    args: { on: { description: "on or off", required: true, type: "positional" } },
    meta: { description: "Turn autopilot on or off", name: "autopilot" },
    run: ({ args }) => autopilot(PROCESS_IO, z.enum(["on", "off"]).parse(args.on) === "on"),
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
      connect(PROCESS_IO, z.enum(INTEGRATION_KINDS).parse(args.kind), {
        from: args.from,
        inbox: args.inbox,
      }),
  }),
  deny: defineCommand({
    args: { task: taskArg },
    meta: { description: "Refuse a held step", name: "deny" },
    run: ({ args }) => deny(PROCESS_IO, args.task),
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
    run: ({ args }) => found(PROCESS_IO, args),
  }),
  inbox: defineCommand({
    meta: { description: "What waits on you: sign-offs, questions, steps, keys", name: "inbox" },
    run: () => inbox(PROCESS_IO),
  }),
  status: defineCommand({
    meta: { description: "The company at a glance", name: "status" },
    run: () => status(PROCESS_IO),
  }),
  tell: defineCommand({
    args: { text: { description: "What to tell the team", required: true, type: "positional" } },
    meta: { description: "Post to #team as the founder, which wakes the lead", name: "tell" },
    run: ({ args }) => tell(PROCESS_IO, args.text),
  }),
  watch: defineCommand({
    meta: { description: "Follow what happens in the office until Ctrl-C", name: "watch" },
    run: () => watch(PROCESS_IO),
  }),
});
