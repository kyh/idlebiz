import { unreachable } from "@repo/domain/errors";
import { z } from "zod";
import {
  ActionAskSchema,
  INTEGRATION_KINDS,
  OrderCardSubjectSchema,
  TASK_ORIGINS,
  TASK_PRIORITIES,
} from "@repo/domain/domain";
import type { BlockedAsk, Task, TaskProvenance, TaskState } from "@repo/domain/domain";
import { HOLD_RULE_IDS } from "@repo/domain/hold-rules";
import { parseJson } from "@repo/domain/json";
import { PACKAGE_SCHEMA, decodeDoc, packageFields } from "./frontmatter.ts";
import type { FrontmatterDoc } from "./frontmatter.ts";

const QUESTION_ESCAPE = "[ask] ";
const ACTION_PREFIX = "[action] ";

const ActionFieldsSchema = ActionAskSchema.omit({ type: true });

const serializeBlockedAsk = (a: BlockedAsk) => {
  switch (a.type) {
    case "question": {
      return a.question.startsWith("[") ? `${QUESTION_ESCAPE}${a.question}` : a.question;
    }

    case "action": {
      const { action, draft, instructions } = a;

      return `${ACTION_PREFIX}${JSON.stringify({ action, draft, instructions })}`;
    }

    case "approval": {
      return `[approve:${a.rule}] ${a.command}`;
    }

    case "integration": {
      return `[connect:${a.integration}] ${a.reason}`;
    }

    default: {
      return unreachable(a);
    }
  }
};

const parseBlockedAsk = (
  s: string,
  productId: string | null,
  held: string | undefined,
): BlockedAsk => {
  if (!s.startsWith("[")) {
    return { question: s, type: "question" };
  }

  if (s.startsWith(QUESTION_ESCAPE)) {
    return { question: s.slice(QUESTION_ESCAPE.length), type: "question" };
  }

  if (s.startsWith(ACTION_PREFIX)) {
    return {
      ...ActionFieldsSchema.parse(parseJson(s.slice(ACTION_PREFIX.length))),
      type: "action",
    };
  }

  const approval = /^\[approve:(?<rule>[a-z-]+)\]\s*(?<command>[\s\S]*)$/u.exec(s)?.groups;
  const rule = HOLD_RULE_IDS.find((id) => id === approval?.rule);

  if (rule !== undefined && approval?.command !== undefined) {
    return { command: approval.command.trim(), rule, type: "approval" };
  }

  const connect = /^\[connect:(?<kind>[a-z-]+)\]\s*(?<reason>[\s\S]*)$/u.exec(s)?.groups;
  const integration = INTEGRATION_KINDS.find((k) => k === connect?.kind);

  if (integration === undefined || connect?.reason === undefined) {
    throw new Error(`an ask this build does not write: ${JSON.stringify(s)}`);
  }

  const ask: BlockedAsk = {
    integration,
    productId,
    reason: connect.reason.trim(),
    type: "integration",
  };

  return held === undefined ? ask : { ...ask, held: held === "" ? [] : held.split(" ") };
};

const TaskFieldsSchema = z.object({
  answers: z.string().optional(),
  assigneeId: z.string().optional(),
  attempts: z.number().int().nonnegative(),
  betId: z.string().optional(),
  completedAt: z.number().optional(),
  createdAt: z.number(),
  priority: z.enum(TASK_PRIORITIES),
  productId: z.string().optional(),
});

const TaskStatusSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("todo") }),
  z.object({
    lastError: z.string().optional(),
    nextAttemptAt: z.number().optional(),
    status: z.literal("queued"),
  }),
  z.object({ runId: z.string(), status: z.literal("running") }),
  z.object({
    askHeld: z.string().optional(),
    askProduct: z.string().optional(),
    blockedQuestion: z.string(),
    status: z.literal("blocked"),
    summary: z.string().optional(),
  }),
  z.object({ status: z.literal("done"), summary: z.string().optional() }),
  z.object({ status: z.literal("superseded"), supersededBy: z.string() }),
  z.object({ status: z.literal("settled") }),
  z.object({ dropReason: z.string(), status: z.literal("dropped") }),
  z.object({ lastError: z.string(), status: z.literal("dead") }),
]);

const TaskProvenanceSchema = z.discriminatedUnion("origin", [
  z.object({ origin: z.enum(TASK_ORIGINS).exclude(["order"]) }),
  z.object({
    origin: z.literal("order"),
    subject: z.string().transform(parseJson).pipe(OrderCardSubjectSchema),
  }),
]);

const TaskDocSchema = z.object({
  body: z.string(),
  fields: packageFields("task"),
  metadata: TaskFieldsSchema.and(TaskStatusSchema).and(TaskProvenanceSchema),
});

const statusFields = (st: TaskState) => {
  switch (st.kind) {
    case "todo": {
      return { status: "todo" } satisfies z.input<typeof TaskStatusSchema>;
    }

    case "queued": {
      return {
        lastError: st.lastError ?? undefined,
        nextAttemptAt: st.nextAttemptAt ?? undefined,
        status: "queued",
      } satisfies z.input<typeof TaskStatusSchema>;
    }

    case "running": {
      return { runId: st.runId, status: "running" } satisfies z.input<typeof TaskStatusSchema>;
    }

    case "blocked": {
      return {
        askHeld: st.ask.type === "integration" ? st.ask.held?.join(" ") : undefined,
        askProduct: st.ask.type === "integration" ? (st.ask.productId ?? undefined) : undefined,
        blockedQuestion: serializeBlockedAsk(st.ask),
        status: "blocked",
        summary: st.summary ?? undefined,
      } satisfies z.input<typeof TaskStatusSchema>;
    }

    case "done": {
      return { status: "done", summary: st.summary ?? undefined } satisfies z.input<
        typeof TaskStatusSchema
      >;
    }

    case "superseded": {
      return { status: "superseded", supersededBy: st.by } satisfies z.input<
        typeof TaskStatusSchema
      >;
    }

    case "settled": {
      return { status: "settled" } satisfies z.input<typeof TaskStatusSchema>;
    }

    case "dropped": {
      return { dropReason: st.reason, status: "dropped" } satisfies z.input<
        typeof TaskStatusSchema
      >;
    }

    case "dead": {
      return { lastError: st.lastError, status: "dead" } satisfies z.input<typeof TaskStatusSchema>;
    }

    default: {
      return unreachable(st);
    }
  }
};

const provenanceFields = (t: Task): z.input<typeof TaskProvenanceSchema> =>
  t.origin === "order"
    ? { origin: t.origin, subject: JSON.stringify(t.subject) }
    : { origin: t.origin };

const taskProvenance = (m: z.output<typeof TaskProvenanceSchema>): TaskProvenance =>
  m.origin === "order" ? { origin: m.origin, subject: m.subject } : { origin: m.origin };

const taskState = (m: z.output<typeof TaskStatusSchema>): TaskState => {
  switch (m.status) {
    case "todo": {
      return { kind: "todo" };
    }

    case "queued": {
      return {
        kind: "queued",
        lastError: m.lastError ?? null,
        nextAttemptAt: m.nextAttemptAt ?? null,
      };
    }

    case "running": {
      return { kind: "running", runId: m.runId };
    }

    case "blocked": {
      return {
        ask: parseBlockedAsk(m.blockedQuestion, m.askProduct ?? null, m.askHeld),
        kind: "blocked",
        summary: m.summary ?? null,
      };
    }

    case "done": {
      return { kind: "done", summary: m.summary ?? null };
    }

    case "superseded": {
      return { by: m.supersededBy, kind: "superseded" };
    }

    case "settled": {
      return { kind: "settled" };
    }

    case "dropped": {
      return { kind: "dropped", reason: m.dropReason };
    }

    case "dead": {
      return { kind: "dead", lastError: m.lastError };
    }

    default: {
      return unreachable(m);
    }
  }
};

export const taskToDoc = (t: Task): z.input<typeof TaskDocSchema> => ({
  body: t.description ? `${t.description}\n` : "",
  fields: { kind: "task", name: t.title, schema: PACKAGE_SCHEMA, slug: t.id },
  metadata: {
    answers: t.answers ?? undefined,
    assigneeId: t.assigneeId ?? undefined,
    attempts: t.attempts,
    betId: t.betId ?? undefined,
    completedAt: t.completedAt ?? undefined,
    createdAt: t.createdAt,
    priority: t.priority,
    productId: t.productId ?? undefined,
    ...statusFields(t.state),
    ...provenanceFields(t),
  },
});

export const docToTask = (doc: FrontmatterDoc): Task => {
  const { body, fields, metadata: m } = decodeDoc(TaskDocSchema, doc);
  const description = body.trim();

  return {
    answers: m.answers ?? null,
    assigneeId: m.assigneeId ?? null,
    attempts: m.attempts,
    betId: m.betId ?? null,
    completedAt: m.completedAt ?? null,
    createdAt: m.createdAt,
    description: description === "" ? null : description,
    id: fields.slug,
    priority: m.priority,
    productId: m.productId ?? null,
    state: taskState(m),
    title: fields.name,
    ...taskProvenance(m),
  };
};
