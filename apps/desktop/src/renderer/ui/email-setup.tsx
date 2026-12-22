import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "#/renderer/api.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import { emailStatusQuery, queryClient } from "#/renderer/state/queries.ts";
import { Failure } from "#/renderer/ui/failure.tsx";
import { Held, UnreadStatus } from "#/renderer/ui/key-entry.tsx";

const emailMoved = async () => {
  await queryClient.invalidateQueries({ queryKey: emailStatusQuery.queryKey });
};

const removeEmail = async () => {
  await api.email.remove();
  await emailMoved();
};

const EMPTY_DRAFT = { from: "", inbox: "", key: "" };

/** The company's own address: the Resend key it sends and reads mail with, who it sends as, and where customers write. */
export const EmailSetup = () => {
  const { data: status, error } = useQuery(emailStatusQuery);
  const [draft, setDraft] = useState(EMPTY_DRAFT);

  const saving = useSubmission(async () => {
    const inbox = draft.inbox.trim();
    await api.email.save({
      from: draft.from.trim(),
      inbox: inbox === "" ? null : inbox,
      key: draft.key.trim(),
    });
    setDraft(EMPTY_DRAFT);
    await emailMoved();
  });

  if (status === undefined) {
    return <UnreadStatus error={error} what="email setup" />;
  }

  const sending = saving.submission.kind === "sending";
  const ready = draft.from.trim() !== "" && draft.key.trim() !== "";
  const saveLabel = status.state === "set" ? "Replace" : "Save";

  return (
    <div className="space-y-2">
      {status.state === "set" ? (
        <Held remove={removeEmail} what="email setup">
          ✓ {status.from}
          {status.inbox === null ? "" : ` · inbox ${status.inbox}`} · key …{status.last4}
        </Held>
      ) : null}
      <input
        value={draft.from}
        onChange={(e) => setDraft({ ...draft, from: e.target.value })}
        placeholder="Sender, e.g. Acme <hello@acme.com>"
        aria-label="Sender address"
        className="px-field w-full"
      />
      <input
        value={draft.inbox}
        onChange={(e) => setDraft({ ...draft, inbox: e.target.value })}
        placeholder="Inbox customers write to (optional)"
        aria-label="Inbox address"
        className="px-field w-full"
      />
      <div className="flex gap-2">
        <input
          value={draft.key}
          onChange={(e) => setDraft({ ...draft, key: e.target.value })}
          placeholder="Resend API key"
          type="password"
          aria-label="Resend API key"
          className="px-field flex-1"
        />
        <button
          type="button"
          onClick={() => saving.submit()}
          disabled={sending || !ready}
          className="px-btn-accent px-btn"
        >
          {sending ? "Checking…" : saveLabel}
        </button>
      </div>
      <Failure submission={saving.submission} doing="save the email setup" />
    </div>
  );
};
