import { unreachable } from "@repo/domain/errors";
import { useEffect, useEffectEvent, useMemo, useReducer, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { orpc } from "#/renderer/api.ts";
import { hear } from "#/renderer/game/office-port.ts";
import { useCompany, useEmployees } from "#/renderer/state/queries.ts";
import { useStore, directEmployee, setTalkingTo } from "#/renderer/state/store.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import type { Submission } from "#/renderer/hooks/use-submission.ts";
import { useTransientNote } from "#/renderer/hooks/use-transient-note.ts";
import { useTypewriter } from "#/renderer/hooks/use-typewriter.ts";
import { ActionCard } from "#/renderer/ui/action-card.tsx";
import { trailOf } from "#/renderer/ui/activity-trail.ts";
import type { Said } from "#/renderer/ui/activity-trail.ts";
import { AnswerForm } from "#/renderer/ui/answer-form.tsx";
import { RichText } from "#/renderer/ui/linkify.tsx";
import { useModal } from "#/renderer/ui/modal.tsx";
import { ChoiceMenu } from "#/renderer/ui/choice-menu.tsx";
import type { Menu } from "#/renderer/ui/choice-menu.tsx";
import { Bust } from "#/renderer/ui/bust.tsx";
import { jobTitle } from "#/renderer/ui/employee-name.ts";
import { EmployeeTag } from "#/renderer/ui/employee-tag.tsx";
import { TypeCursor } from "#/renderer/ui/type-cursor.tsx";
import type { ActivityEvent, ActivityKind } from "@repo/domain/activity";
import { taskIn } from "@repo/domain/domain";
import type { ChatOption, Employee, Task } from "@repo/domain/domain";
import { cn } from "cn";

const NOTE_MS = 1800;

const HINTS = {
  menu: "↑↓ move · ⏎ select · esc leave",
  talk: "⏎ send · esc back",
};

type Spoken = Extract<ActivityEvent, { kind: "chat" | "message" | "ship" }>;

const isSpoken = (a: ActivityEvent): a is Spoken =>
  a.kind === "chat" || a.kind === "message" || a.kind === "ship";

const speechFor = (
  latest: Spoken | undefined,
  working: boolean,
  running: { title: string } | undefined,
) => {
  if (latest) {
    return latest.kind === "ship" ? `Shipped it! ${latest.message}` : latest.message;
  }

  if (!working) {
    return "All quiet. What should I do next?";
  }

  return running ? `On it — "${running.title}".` : "Heads down on something right now.";
};

type Row = { kind: "ask"; option: ChatOption } | { kind: "talk" } | { kind: "leave" };

const labelOf = (row: Row) => {
  switch (row.kind) {
    case "ask": {
      return row.option.label;
    }

    case "talk": {
      return "Talk…";
    }

    case "leave": {
      return "Leave";
    }

    default: {
      return unreachable(row);
    }
  }
};

const keyOf = (row: Row) => (row.kind === "ask" ? `ask:${row.option.label}` : row.kind);

const SPEECH_CLASS = "text-sm leading-relaxed break-words text-fg";

const Speech = ({ text }: { text: string }) => {
  const { shown, done, skip } = useTypewriter(text);

  if (done) {
    return (
      <div className={cn(SPEECH_CLASS, "select-text")} style={{ cursor: "default" }}>
        <RichText text={text} />
        <TypeCursor done more />
      </div>
    );
  }

  return (
    <button type="button" onClick={skip} className={cn(SPEECH_CLASS, "block w-full text-left")}>
      {shown}
      <TypeCursor done={false} more={false} />
    </button>
  );
};

const TalkInput = ({
  name,
  value,
  sending,
  onChange,
  onSubmit,
}: {
  name: string;
  value: string;
  sending: boolean;
  onChange: (v: string) => void;
  onSubmit: () => void;
}) => (
  <form
    className="flex items-center gap-2"
    onSubmit={(e) => {
      e.preventDefault();
      onSubmit();
    }}
  >
    <input
      value={value}
      readOnly={sending}
      onChange={(e) => onChange(e.target.value)}
      placeholder={`Tell ${name} what to do…`}
      className="px-field flex-1"
      autoFocus
    />
    <button type="submit" disabled={!value.trim() || sending} className="px-btn-accent px-btn">
      {sending ? "Sending…" : "Send"}
    </button>
  </form>
);

const SendStatus = ({ submission, note }: { submission: Submission; note: string | null }) => {
  if (submission.kind === "failed") {
    return (
      <div role="alert" className="mt-1 text-center text-xs text-danger">
        Could not send: {submission.message}
      </div>
    );
  }

  if (submission.kind !== "sending" && note) {
    return <div className="mt-1 text-center text-xs text-ok">{note}</div>;
  }

  return null;
};

interface LineStyle {
  color: string;
  prefix: string;
}

const LINE_STYLES = new Map<ActivityKind, LineStyle>([
  ["tool_call", { color: "text-line-tool", prefix: "⚙ " }],
  ["message", { color: "text-fg", prefix: "💬 " }],
  ["ship", { color: "text-line-ship", prefix: "📦 " }],
  ["chat", { color: "text-line-chat", prefix: "🗨 " }],
  ["status", { color: "text-line-quiet", prefix: "› " }],
]);

const QUIET_LINE: LineStyle = { color: "text-line-quiet", prefix: "· " };

const FeedLine = ({ e }: { e: Said }) => {
  const { color, prefix } = LINE_STYLES.get(e.kind) ?? QUIET_LINE;

  return (
    <div className={cn("break-words select-text", color)}>
      {prefix}
      <RichText text={e.message.slice(0, 300)} />
    </div>
  );
};

interface Talk {
  mode: "menu" | "talk";
  draft: string;
}

type TalkEvent =
  | { kind: "talk" }
  | { kind: "back" }
  | { kind: "typed"; draft: string }
  | { kind: "sent" };

const nextTalk = (talk: Talk, e: TalkEvent) => {
  switch (e.kind) {
    case "talk": {
      return { ...talk, mode: "talk" } satisfies Talk;
    }

    case "back": {
      return { ...talk, mode: "menu" } satisfies Talk;
    }

    case "typed": {
      return { ...talk, draft: e.draft } satisfies Talk;
    }

    case "sent": {
      return { draft: "", mode: "menu" } satisfies Talk;
    }

    default: {
      return unreachable(e);
    }
  }
};

const MENU: Talk = { draft: "", mode: "menu" };

const NO_TASKS: Task[] = [];
const NO_OPTIONS: ChatOption[] = [];

const DialoguePanel = ({ emp, onClose }: { emp: Employee; onClose: () => void }) => {
  useModal();
  const company = useCompany();
  const activity = useStore((s) => s.activity);
  const [{ mode, draft }, dispatch] = useReducer(nextTalk, MENU);
  const [chosen, setChosen] = useState<string | null>(null);
  const [note, showNote] = useTransientNote(NOTE_MS);

  const mine = useMemo(
    () => activity.filter((a) => "employeeId" in a && a.employeeId === emp.id),
    [activity, emp.id],
  );

  const listed = useQuery({
    ...orpc.tasks.list.queryOptions({
      input: { assigneeId: emp.id, status: ["queued", "running", "blocked"] },
    }),
    enabled: company !== null,
  });

  const offered = useQuery(orpc.employees.options.queryOptions({ input: { employeeId: emp.id } }));
  const tasks = listed.data ?? NO_TASKS;
  const options = offered.data ?? NO_OPTIONS;

  const asked = tasks
    .filter(taskIn("blocked"))
    .find((t) => t.state.ask.type === "question" || t.state.ask.type === "action");

  const rows: Row[] = [
    ...options.map((option) => ({ kind: "ask", option }) satisfies Row),
    { kind: "talk" },
    { kind: "leave" },
  ];

  const { submission, submit } = useSubmission(
    async (said: { instruction: string; typed: boolean }) => {
      await directEmployee(emp.id, said.instruction);
      showNote(`Sent to ${emp.name} ✓`);

      if (said.typed) {
        dispatch({ kind: "sent" });
      }
    },
  );

  const send = (instruction: string, typed = false) => {
    if (submission.kind !== "sending") {
      submit({ instruction, typed });
    }
  };

  const choose = (i: number) => {
    if (submission.kind === "sending") {
      return;
    }

    const row = rows[i];

    if (!row) {
      return;
    }

    switch (row.kind) {
      case "talk": {
        dispatch({ kind: "talk" });
        break;
      }

      case "leave": {
        onClose();
        break;
      }

      case "ask": {
        send(row.option.instruction);
        break;
      }

      default: {
        return unreachable(row);
      }
    }
  };

  const submitTalk = () => {
    const text = draft.trim();

    if (text) {
      send(text, true);
    }
  };

  const sending = submission.kind === "sending";
  const at = rows.findIndex((row) => keyOf(row) === chosen);

  const menu: Menu = {
    cursor: Math.max(0, at),
    items: rows.map((row) => ({ disabled: sending, label: labelOf(row) })),
    pick: choose,
    setCursor: (i) => {
      const row = rows[i];

      if (row) {
        setChosen(keyOf(row));
      }
    },
  };

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.isComposing) {
      return;
    }

    e.preventDefault();

    if (mode === "talk") {
      dispatch({ kind: "back" });
    } else {
      onClose();
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", onKey);

    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  if (!company) {
    return null;
  }

  const spoken = mine.filter(isSpoken).filter((a) => a.message);
  const latest = spoken.at(-1);
  const trail = trailOf(mine, latest);
  const working = emp.status === "working";
  const running = tasks.find((t) => t.state.kind === "running" || t.state.kind === "queued");
  const speech = speechFor(latest, working, running);

  return (
    <div className="pointer-events-auto absolute inset-x-0 bottom-0 z-20 flex justify-center px-4 pb-6">
      <div className="dlg">
        {mode === "menu" && !listed.isPending && !offered.isPending ? (
          <ChoiceMenu menu={menu} className="dlg-menu" refocusKey={asked?.id ?? null} />
        ) : null}
        <div className="px-battle px-pop dlg-box">
          <div className="dlg-bust">
            <Bust seed={emp.spriteSeed} size="lg" alt={emp.name} />
          </div>
          <div className="dlg-body">
            <EmployeeTag name={emp.name} title={jobTitle(emp)} status={emp.status} size="lg" />
            {asked ? (
              <div className="px-scroll min-h-0 overflow-y-auto">
                {asked.state.ask.type === "action" ? (
                  <ActionCard key={asked.id} t={asked} by={emp.name} ask={asked.state.ask} />
                ) : null}
                {asked.state.ask.type === "question" ? (
                  <div className="px-inset px-inset-warn p-2.5">
                    <div className="text-xs text-danger">❗ {emp.name} needs your call:</div>
                    <div className="mt-1 text-sm leading-snug whitespace-pre-wrap text-fg select-text">
                      <RichText text={asked.state.ask.question} />
                    </div>
                    <AnswerForm
                      key={asked.id}
                      task={asked}
                      autoFocus={mode === "menu"}
                      onSent={() => showNote("Answer sent ✓")}
                    />
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="px-scroll flex min-h-16 flex-1 flex-col overflow-y-auto">
                <Speech key={latest?.id ?? "flavor"} text={speech.slice(0, 280)} />
                {trail.length > 0 ? (
                  <div className="mt-auto space-y-0.5 pt-2 text-xs leading-snug opacity-70">
                    {trail.map((a) => (
                      <FeedLine key={a.id} e={a} />
                    ))}
                  </div>
                ) : null}
              </div>
            )}
            {mode === "talk" ? (
              <TalkInput
                name={emp.name}
                value={draft}
                sending={sending}
                onChange={(typed) => dispatch({ draft: typed, kind: "typed" })}
                onSubmit={() => {
                  submitTalk();
                }}
              />
            ) : null}
            <SendStatus submission={submission} note={note} />
            <div className="px-hint mt-auto text-right">{HINTS[mode]}</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Leave (esc)"
            className="absolute top-0 right-0 p-2.5 text-sm leading-none text-fg-dim hover:text-fg"
          >
            ✕
          </button>
        </div>
      </div>
    </div>
  );
};

export const Dialogue = () => {
  const game = useStore((s) => s.game);
  const employees = useEmployees();
  const talkingTo = useStore((s) => s.talkingTo);

  useEffect(() => {
    if (!game) {
      return;
    }

    return hear(game, "npc-interact", ({ employeeId }) => setTalkingTo(employeeId));
  }, [game]);

  const emp = employees.find((e) => e.id === talkingTo);

  if (!emp) {
    return null;
  }

  return <DialoguePanel key={emp.id} emp={emp} onClose={() => setTalkingTo(null)} />;
};
