import { useState } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, orpc } from "#/renderer/api.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import { queryClient, useCompany, useStripeKey } from "#/renderer/state/queries.ts";
import { ChargingKey, PrintfulToken } from "#/renderer/ui/budget-modal.tsx";
import { EmailSetup } from "#/renderer/ui/email-setup.tsx";
import { Failure } from "#/renderer/ui/failure.tsx";
import { Modal } from "#/renderer/ui/modal.tsx";
import { NeonKey } from "#/renderer/ui/neon-key.tsx";
import { StandingSignOffs } from "#/renderer/ui/settings.tsx";
import { setupProgress } from "#/renderer/ui/setup-progress.ts";

const vercelToken = orpc.vercel.tokenStatus.queryOptions();
const emailStatus = orpc.email.status.queryOptions();
const neonKey = orpc.neon.keyStatus.queryOptions();
const printfulToken = orpc.printful.tokenStatus.queryOptions();

const VercelToken = () => {
  const { data: status } = useQuery(vercelToken);
  const [draft, setDraft] = useState("");

  const saving = useSubmission(async (token: string) => {
    await api.vercel.saveCompanyToken({ token });
    setDraft("");
    await queryClient.invalidateQueries({ queryKey: vercelToken.queryKey });
  });

  const token = draft.trim();
  const sending = saving.submission.kind === "sending";
  const set = status?.state === "set";
  const saveLabel = set ? "Replace" : "Save";

  return (
    <div className="space-y-2">
      {status?.state === "set" ? (
        <div className="text-sm text-fg">✓ token …{status.last4}</div>
      ) : null}
      <div className="flex gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={set ? "New token" : "Vercel token"}
          type="password"
          aria-label={set ? "New Vercel token" : "Vercel token"}
          className="px-field flex-1"
        />
        <button
          type="button"
          onClick={() => saving.submit(token)}
          disabled={sending || token.length === 0}
          className="px-btn-accent px-btn"
        >
          {sending ? "Checking…" : saveLabel}
        </button>
      </div>
      <Failure submission={saving.submission} doing="save the token" />
    </div>
  );
};

const Step = ({
  done,
  title,
  why,
  children,
}: {
  done: boolean;
  title: string;
  why: string;
  children: ReactNode;
}) => (
  <div className="px-inset space-y-2 p-3">
    <div className="flex items-baseline justify-between gap-2">
      <span className="px-label text-fg">
        {done ? "✓" : "○"} {title}
      </span>
    </div>
    <div className="text-xs leading-snug text-fg-dim">{why}</div>
    {children}
  </div>
);

/** Everything the company needs to run without the founder, connected in one place. */
export const SetupModal = ({ onClose }: { onClose: () => void }) => {
  const company = useCompany();
  const stripeKey = useStripeKey();
  const vercel = useQuery(vercelToken).data;
  const email = useQuery(emailStatus).data;
  const neon = useQuery(neonKey).data;
  const printful = useQuery(printfulToken).data;

  const progress = setupProgress({
    email: email?.state === "set",
    neon: neon?.state === "set",
    stripe: stripeKey.state === "set" && stripeKey.livemode,
    vercel: vercel?.state === "set",
  });

  return (
    <Modal
      title="Make it autonomous"
      subtitle={`${progress.done} of ${progress.total} connected · ${progress.verdict}`}
      width="2xl"
      onClose={onClose}
    >
      <div className="space-y-3">
        <div className="text-sm leading-snug text-fg">
          Your team can ship, sell, write to customers and keep data only with these. Each key stays
          on this Mac and no employee ever holds it. Skip any now: the team asks with a card when it
          needs one.
        </div>
        <Step
          done={progress.steps.vercel}
          title="Vercel · hosting"
          why="Deploys each product to a public URL, counts its visitors and points domains at it. Make a token at vercel.com/account/tokens."
        >
          <VercelToken />
        </Step>
        <Step
          done={progress.steps.stripe}
          title="Stripe · revenue"
          why="Payment links the team makes, and the real revenue that judges its bets. A live key; a restricted one needs Write on Payment Links and Read on Charges and Checkout Sessions."
        >
          <ChargingKey stripeKey={stripeKey} />
        </Step>
        <Step
          done={progress.steps.email}
          title="Email · Resend"
          why="An address the company mails customers from and reads replies at, which wake the lead. Verify your domain and turn on receiving at resend.com, then make a Full access key."
        >
          <EmailSetup />
        </Step>
        <Step
          done={progress.steps.neon}
          title="Databases · Neon"
          why="A Postgres database for each product that keeps users or data. Make an organization API key in the Neon Console."
        >
          <NeonKey />
        </Step>
        <Step
          done={printful?.state === "set"}
          title="Printful · optional"
          why="Only for printed goods: the team lists them and Printful prints and ships each order. A private token for one store, with View and manage orders."
        >
          <PrintfulToken />
        </Step>
        {company ? <StandingSignOffs company={company} /> : null}
        <div className="flex justify-end">
          <button type="button" onClick={onClose} className="px-btn-accent px-btn">
            {progress.done === progress.total ? "Start the company" : "Done for now"}
          </button>
        </div>
      </div>
    </Modal>
  );
};
