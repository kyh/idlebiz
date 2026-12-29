import { useQuery } from "@tanstack/react-query";
import type { ConnectedService } from "@repo/domain/connections";
import { api } from "#/renderer/api.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import { connectionsQuery } from "#/renderer/state/queries.ts";
import { connectionView } from "#/renderer/ui/connection.ts";
import type { ConnectionView } from "#/renderer/ui/connection.ts";
import { Failure } from "#/renderer/ui/failure.tsx";
import { UnreadStatus } from "#/renderer/ui/key-entry.tsx";

const Going = ({ doing, page }: Extract<ConnectionView, { kind: "going" }>) => {
  const cancelling = useSubmission(async () => {
    await api.connections.cancel();
  });

  return (
    <div className="px-inset space-y-2 p-3">
      <output className="block text-sm text-fg">{doing}</output>
      {page?.code ? (
        <div className="text-xs text-fg-dim">
          The page shows this code. Approve only if it matches:
          <span className="px-badge px-quiet ml-2 select-text">{page.code}</span>
        </div>
      ) : null}
      <div className="flex items-center gap-3">
        {page === null ? null : (
          <a
            href={page.url}
            target="_blank"
            rel="noreferrer"
            className="px-btn-accent px-btn inline-flex items-center"
          >
            Open the page again
          </a>
        )}
        <button
          type="button"
          onClick={() => cancelling.submit()}
          disabled={cancelling.submission.kind === "sending"}
          className="px-link"
        >
          cancel
        </button>
      </div>
      <Failure submission={cancelling.submission} doing="cancel" />
    </div>
  );
};

/** Connects one of the founder's accounts through Stripe, and shows what it waits on. */
export const Connection = ({ service }: { service: ConnectedService }) => {
  const { data: connections, error } = useQuery(connectionsQuery);

  const connecting = useSubmission(async () => {
    await api.connections.connect({ service });
  });

  if (connections === undefined) {
    return <UnreadStatus error={error} what="connection" />;
  }

  const view = connectionView(connections, service);

  if (view.kind === "going") {
    return <Going {...view} />;
  }

  const connected = connections.connected.includes(service);

  if (view.kind === "connected") {
    return <div className="text-sm text-fg">✓ Connected</div>;
  }

  return (
    <div className="space-y-2">
      {view.failure === null ? null : (
        <div role="alert" className="text-xs text-danger">
          Not connected: {view.failure}
        </div>
      )}
      <div className="flex items-center gap-3">
        {connected && view.failure === null ? (
          <span className="text-sm text-fg">✓ Connected</span>
        ) : null}
        <button
          type="button"
          onClick={() => connecting.submit()}
          disabled={view.held !== null || connecting.submission.kind === "sending"}
          className={connected ? "px-link" : "px-btn-accent px-btn"}
        >
          {view.button}
        </button>
        {view.held === null ? null : <span className="text-xs text-fg-dim">{view.held}</span>}
      </div>
      <Failure submission={connecting.submission} doing="connect" />
    </div>
  );
};
