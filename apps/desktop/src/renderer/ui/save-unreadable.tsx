import { AlertDialog } from "@base-ui/react/alert-dialog";
import { api } from "#/renderer/api.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import { Curtain } from "#/renderer/ui/curtain.tsx";
import { Failure } from "#/renderer/ui/failure.tsx";
import { SaveIssues } from "#/renderer/ui/save-issues.tsx";
import type { LoadSkip } from "@repo/domain/domain";

export const SaveUnreadable = ({ issues }: { issues: LoadSkip[] }) => {
  const newer = issues.every((issue) => issue.newerBuild);
  const opening = useSubmission(() => api.save.openFolder());

  return (
    <Curtain>
      <AlertDialog.Title className="text-base text-fg">
        {newer ? "Your save is from a newer IdleBiz" : "Your save can't be read"}
      </AlertDialog.Title>
      <AlertDialog.Description className="mt-1 text-sm leading-relaxed text-fg-dim">
        {newer
          ? "Update IdleBiz to open it. Leave the save folder as it is: editing or moving it would lose what the newer version added."
          : "The company folder under ~/.idlebiz holds no COMPANY.md this build can read. Fix or move it, then relaunch."}
      </AlertDialog.Description>
      <div className="mt-3">
        <SaveIssues issues={issues} />
      </div>
      {newer ? null : (
        <div className="mt-3 flex flex-col items-end">
          <button
            type="button"
            onClick={() => opening.submit()}
            disabled={opening.submission.kind === "sending"}
            className="px-btn-accent px-btn"
          >
            Open save folder
          </button>
          <Failure submission={opening.submission} doing="open the save folder" />
        </div>
      )}
    </Curtain>
  );
};
