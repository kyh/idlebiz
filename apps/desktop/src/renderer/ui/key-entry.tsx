import { useState } from "react";
import type { ReactNode } from "react";
import { errorMessage } from "@repo/domain/errors";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import { Failure } from "#/renderer/ui/failure.tsx";

/** What stands where a key's status would while main has not answered: nothing, or why it could not. */
export const UnreadStatus = ({ error, what }: { error: Error | null; what: string }) =>
  error === null ? null : (
    <div role="alert" className="text-xs text-danger">
      Could not read the {what}: {errorMessage(error)}
    </div>
  );

/** What IdleBiz holds already, and the button that lets it go. */
export const Held = ({
  children,
  remove,
  what,
}: {
  children: ReactNode;
  remove: () => Promise<void>;
  what: string;
}) => {
  const removing = useSubmission(remove);

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-fg">{children}</span>
        <button
          type="button"
          onClick={() => removing.submit()}
          disabled={removing.submission.kind === "sending"}
          className="px-btn"
        >
          Remove
        </button>
      </div>
      <Failure submission={removing.submission} doing={`remove the ${what}`} />
    </div>
  );
};

/** One secret pasted and handed to main, which checks it with its vendor before keeping it. */
export const KeyEntry = ({
  held,
  label,
  placeholder,
  save,
  what,
}: {
  /** Whether a key is kept already, which this one replaces. */
  held: boolean;
  label: string;
  placeholder: string;
  save: (key: string) => Promise<void>;
  what: "key" | "token";
}) => {
  const [draft, setDraft] = useState("");

  const saving = useSubmission(async (key: string) => {
    await save(key);
    setDraft("");
  });

  const key = draft.trim();
  const sending = saving.submission.kind === "sending";
  const saveLabel = held ? "Replace" : "Save";

  return (
    <div>
      <div className="flex gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={placeholder}
          type="password"
          autoComplete="off"
          aria-label={held ? `New ${label}` : label}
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
      <Failure submission={saving.submission} doing={`save the ${what}`} />
    </div>
  );
};
