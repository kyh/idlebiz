import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, orpc } from "#/renderer/api.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import { queryClient } from "#/renderer/state/queries.ts";
import { Failure } from "#/renderer/ui/failure.tsx";
import { RichText } from "#/renderer/ui/linkify.tsx";
import { Modal } from "#/renderer/ui/modal.tsx";
import { BRAND_FILE, FOUNDER_FILE, LESSONS_FILE, PLAN_FILE } from "@repo/domain/library";
import type { LibraryEntry, PlanProgress } from "@repo/domain/library";
import type { Contact } from "@repo/domain/contacts";
import { errorMessage } from "@repo/domain/errors";
import { formatDate } from "@repo/domain/format";
import { cn } from "cn";

const LIBRARY_REFRESH_MS = 10_000;

const libraryQuery = {
  ...orpc.library.view.queryOptions(),
  refetchInterval: LIBRARY_REFRESH_MS,
  refetchOnMount: "always",
  staleTime: 0,
} as const;

const fileQuery = (path: string) =>
  ({
    ...orpc.library.read.queryOptions({ input: { path } }),
    refetchOnMount: "always",
    staleTime: 0,
  }) as const;

const contactsQuery = {
  ...orpc.contacts.list.queryOptions(),
  refetchInterval: LIBRARY_REFRESH_MS,
  refetchOnMount: "always",
  staleTime: 0,
} as const;

const dealings = ({ touches, product }: Contact) =>
  [
    touches.bought > 0 ? `💵 ${touches.bought}${product === null ? "" : ` ${product}`}` : null,
    touches.wrote > 0 ? `📨 ${touches.wrote}` : null,
    touches.mailed > 0 ? `📧 ${touches.mailed}` : null,
  ]
    .filter((bit) => bit !== null)
    .join(" · ");

const Contacts = () => {
  const contacts = useQuery(contactsQuery);

  if (contacts.isError) {
    return <div className="text-sm text-danger">{errorMessage(contacts.error)}</div>;
  }

  if (contacts.data?.length === 0) {
    return (
      <div className="text-sm text-fg-dim">
        Nobody yet: people appear once they write in, are mailed or pay.
      </div>
    );
  }

  return (
    <div className="max-h-56 space-y-1 overflow-y-auto">
      {contacts.data?.map((contact) => (
        <div key={contact.email} className="px-inset px-3 py-2 text-sm">
          <div className="flex justify-between gap-2">
            <span className="truncate text-fg select-text">
              {contact.name === null ? contact.email : `${contact.name} · ${contact.email}`}
            </span>
            <span className="shrink-0 text-xs text-fg-dim">{dealings(contact)}</span>
          </div>
          {contact.notes.at(-1) ? (
            <div className="truncate text-xs text-fg-mid">{contact.notes.at(-1)?.text}</div>
          ) : null}
        </div>
      ))}
    </div>
  );
};

const PlanBar = ({ plan }: { plan: PlanProgress | null }) => {
  if (plan === null) {
    return (
      <div className="text-sm text-fg-dim">
        No plan yet: the lead writes {PLAN_FILE} as a checklist of milestones.
      </div>
    );
  }

  const percent = Math.round((plan.done / plan.total) * 100);

  return (
    <div className="space-y-1">
      <div className="flex justify-between text-sm text-fg">
        <span>Plan</span>
        <span>
          {plan.done}/{plan.total} milestones
        </span>
      </div>
      <div className="px-inset h-2">
        <div className="h-full bg-ok" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
};

const FileText = ({ path }: { path: string }) => {
  const file = useQuery(fileQuery(path));

  if (file.isPending) {
    return <div className="text-xs text-fg-dim">Loading…</div>;
  }

  if (file.isError) {
    return <div className="text-xs text-danger">{errorMessage(file.error)}</div>;
  }

  if (file.data === null) {
    return <div className="text-xs text-fg-dim">This file can&rsquo;t be shown.</div>;
  }

  return (
    <p className="max-h-72 overflow-y-auto text-xs leading-relaxed whitespace-pre-wrap text-fg-mid select-text">
      <RichText text={file.data.text} />
      {file.data.cut ? "\n…" : ""}
    </p>
  );
};

const PINNED: ReadonlySet<string> = new Set([FOUNDER_FILE, BRAND_FILE, PLAN_FILE, LESSONS_FILE]);

const FileRow = ({
  entry,
  open,
  onToggle,
}: {
  entry: LibraryEntry;
  open: boolean;
  onToggle: () => void;
}) => {
  const pinned = PINNED.has(entry.path);

  return (
    <div className="px-inset p-2.5">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-baseline gap-2 text-left"
      >
        <span className="text-xs text-fg-dim">{open ? "▼" : "▶"}</span>
        <span
          className={cn("min-w-0 flex-1 truncate text-sm", pinned ? "text-accent-lo" : "text-fg")}
        >
          {entry.path}
        </span>
        <span className="shrink-0 text-xs text-fg-dim">{formatDate(entry.updatedAt)}</span>
      </button>
      {open ? (
        <div className="mt-2">
          <FileText path={entry.path} />
        </div>
      ) : null}
    </div>
  );
};

const AddNote = () => {
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");

  const saving = useSubmission(async () => {
    await api.library.addNote({ text: text.trim(), title: title.trim() });
    setTitle("");
    setText("");
    await queryClient.invalidateQueries({ queryKey: libraryQuery.queryKey });
  });

  const sending = saving.submission.kind === "sending";

  return (
    <div className="space-y-2">
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Title"
        aria-label="Note title"
        maxLength={80}
        className="px-field w-full"
      />
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        placeholder="What the team should know: your pitch, customers, pricing, a link to read…"
        aria-label="Note text"
        className="px-field w-full resize-y"
      />
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => saving.submit()}
          disabled={sending || title.trim() === "" || text.trim() === ""}
          className="px-btn-accent px-btn"
        >
          {sending ? "Saving…" : "Add to library"}
        </button>
      </div>
      <Failure submission={saving.submission} doing="save the note" />
    </div>
  );
};

/** The company's own knowledge: its plan's progress, the library the team keeps, and the founder's notes. */
export const CompanyPanel = ({ onClose }: { onClose: () => void }) => {
  const library = useQuery(libraryQuery);
  const [open, setOpen] = useState<string | null>(null);
  const count = library.data?.entries.length ?? 0;

  return (
    <Modal title="Company" subtitle={`${count} in the library`} width="2xl" onClose={onClose}>
      <div className="space-y-4">
        <PlanBar plan={library.data?.plan ?? null} />
        <div>
          <div className="px-label mb-2 text-fg-dim">Library</div>
          <div className="space-y-1.5">
            {library.isError ? (
              <div className="text-sm text-danger">{errorMessage(library.error)}</div>
            ) : null}
            {library.data?.entries.length === 0 ? (
              <div className="text-sm text-fg-dim">
                Empty so far: the team saves its brand, plan and research here.
              </div>
            ) : null}
            {library.data?.entries.map((entry) => (
              <FileRow
                key={entry.path}
                entry={entry}
                open={open === entry.path}
                onToggle={() => setOpen(open === entry.path ? null : entry.path)}
              />
            ))}
          </div>
        </div>
        <div>
          <div className="px-label mb-2 text-fg-dim">People</div>
          <Contacts />
        </div>
        <div>
          <div className="px-label mb-2 text-fg-dim">Tell the team</div>
          <AddNote />
        </div>
      </div>
    </Modal>
  );
};
