import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "#/renderer/api.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import { emailStatusQuery, queryClient } from "#/renderer/state/queries.ts";
import { Connection } from "#/renderer/ui/connection.tsx";
import { Failure } from "#/renderer/ui/failure.tsx";
import { RichText } from "#/renderer/ui/linkify.tsx";
import { Held, UnreadStatus } from "#/renderer/ui/key-entry.tsx";

const emailMoved = async () => {
  await queryClient.invalidateQueries({ queryKey: emailStatusQuery.queryKey });
};

const removeEmail = async () => {
  await api.email.remove();
  await emailMoved();
};

const EMPTY_DRAFT = { from: "", inbox: "" };

/** The company's own address: the Resend account it mails through, then who it sends as and where customers write. */
export const EmailSetup = () => {
  const { data: status, error } = useQuery(emailStatusQuery);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [editing, setEditing] = useState(false);

  const saving = useSubmission(async () => {
    const inbox = draft.inbox.trim();
    await api.email.save({ from: draft.from.trim(), inbox: inbox === "" ? null : inbox });
    setDraft(EMPTY_DRAFT);
    setEditing(false);
    await emailMoved();
  });

  const sending = saving.submission.kind === "sending";
  const ready = draft.from.trim() !== "";
  const named = status?.state === "set";
  const naming = status?.state === "no-sender" || (named && editing);

  return (
    <div className="space-y-2">
      {status === undefined ? <UnreadStatus error={error} what="email setup" /> : null}
      {status?.state === "set" ? (
        <Held remove={removeEmail} what="email setup">
          ✓ {status.from}
          {status.inbox === null ? "" : ` · inbox ${status.inbox}`}
        </Held>
      ) : null}
      {status?.state === "no-sender" ? (
        <div className="text-sm leading-snug text-fg">
          One step left: verify your domain and turn on receiving at{" "}
          <RichText text="https://resend.com/domains" />, then name the sender.
        </div>
      ) : null}
      {named && !editing ? (
        <button type="button" onClick={() => setEditing(true)} className="px-link">
          Change the address
        </button>
      ) : null}
      {naming ? (
        <div className="space-y-2">
          <input
            value={draft.from}
            onChange={(e) => setDraft({ ...draft, from: e.target.value })}
            placeholder="Sender, e.g. Acme <hello@acme.com>"
            aria-label="Sender address"
            className="px-field w-full"
          />
          <div className="flex gap-2">
            <input
              value={draft.inbox}
              onChange={(e) => setDraft({ ...draft, inbox: e.target.value })}
              placeholder="Inbox customers write to (optional)"
              aria-label="Inbox address"
              className="px-field flex-1"
            />
            <button
              type="button"
              onClick={() => saving.submit()}
              disabled={sending || !ready}
              className="px-btn-accent px-btn"
            >
              {sending ? "Saving…" : "Save"}
            </button>
          </div>
          <Failure submission={saving.submission} doing="save the email setup" />
        </div>
      ) : null}
      <Connection service="email" />
    </div>
  );
};
