import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, orpc } from "#/renderer/api.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import { queryClient } from "#/renderer/state/queries.ts";
import { Failure } from "#/renderer/ui/failure.tsx";
import { errorMessage } from "@repo/domain/errors";

const neonKey = orpc.neon.keyStatus.queryOptions();

const neonKeyMoved = async () => {
  await queryClient.invalidateQueries({ queryKey: neonKey.queryKey });
};

/** The founder's Neon key, which gives each product a Postgres database of its own. */
export const NeonKey = () => {
  const { data: status, error } = useQuery(neonKey);
  const [draft, setDraft] = useState("");

  const saving = useSubmission(async (key: string) => {
    await api.neon.saveKey({ key });
    setDraft("");
    await neonKeyMoved();
  });

  const removing = useSubmission(async () => {
    await api.neon.removeKey();
    await neonKeyMoved();
  });

  if (status === undefined) {
    return error === null ? null : (
      <div role="alert" className="text-xs text-danger">
        Could not read the Neon key: {errorMessage(error)}
      </div>
    );
  }

  const key = draft.trim();
  const sending = saving.submission.kind === "sending";
  const set = status.state === "set";
  const saveLabel = set ? "Replace key" : "Save key";

  const entry = (
    <div>
      <div className="flex gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={set ? "New API key" : "Organization API key"}
          type="password"
          aria-label={set ? "New Neon API key" : "Neon API key"}
          className="px-field flex-1"
        />
        <button
          type="button"
          onClick={() => saving.submit(key)}
          disabled={sending || key.length === 0}
          className="px-btn-accent px-btn"
        >
          {sending ? "Checking…" : saveLabel}
        </button>
      </div>
      <Failure submission={saving.submission} doing="save the key" />
    </div>
  );

  if (!set) {
    return entry;
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-fg">✓ key …{status.last4}</span>
        <button
          type="button"
          onClick={() => removing.submit()}
          disabled={removing.submission.kind === "sending"}
          className="px-btn"
        >
          Remove key
        </button>
      </div>
      <Failure submission={removing.submission} doing="remove the key" />
      {entry}
    </div>
  );
};
