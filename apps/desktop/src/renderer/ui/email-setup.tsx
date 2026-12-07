import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, orpc } from "#/renderer/api.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import { queryClient } from "#/renderer/state/queries.ts";
import { Failure } from "#/renderer/ui/failure.tsx";
import { errorMessage } from "@repo/domain/errors";

const emailStatus = orpc.email.status.queryOptions();

const emailMoved = async () => {
  await queryClient.invalidateQueries({ queryKey: emailStatus.queryKey });
};

const EMPTY_DRAFT = { from: "", inbox: "", key: "" };

/** The company's own address: the Resend key it sends and reads mail with, who it sends as, and where customers write. */
export const EmailSetup = () => {
  const { data: status, error } = useQuery(emailStatus);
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

  const removing = useSubmission(async () => {
    await api.email.remove();
    await emailMoved();
  });

  if (status === undefined) {
    return error === null ? null : (
      <div role="alert" className="text-xs text-danger">
        Could not read the email setup: {errorMessage(error)}
      </div>
    );
  }

  const sending = saving.submission.kind === "sending";
  const set = status.state === "set";
  const ready = draft.from.trim() !== "" && draft.key.trim() !== "";
  const saveLabel = set ? "Replace" : "Save";

  const entry = (
    <div className="space-y-2">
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

  if (!set) {
    return entry;
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-fg">
          ✓ {status.from}
          {status.inbox === null ? "" : ` · inbox ${status.inbox}`} · key …{status.last4}
        </span>
        <button
          type="button"
          onClick={() => removing.submit()}
          disabled={removing.submission.kind === "sending"}
          className="px-btn"
        >
          Remove
        </button>
      </div>
      <Failure submission={removing.submission} doing="remove the email setup" />
      {entry}
    </div>
  );
};
