import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import {
  connectionsQuery,
  emailStatusQuery,
  printfulTokenQuery,
  useCompany,
  useStripeKey,
  whopKeyQuery,
} from "#/renderer/state/queries.ts";
import { waitingOnFounder } from "#/renderer/ui/connection.ts";
import { Connection } from "#/renderer/ui/connection.tsx";
import { EmailSetup } from "#/renderer/ui/email-setup.tsx";
import { Modal } from "#/renderer/ui/modal.tsx";
import { PrintfulToken, StripeKey, WhopKey } from "#/renderer/ui/keys.tsx";
import { StandingSignOffs } from "#/renderer/ui/settings.tsx";
import { setupProgress } from "#/renderer/ui/setup-progress.ts";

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
  const connections = useQuery(connectionsQuery).data;
  const connected = connections?.connected ?? [];
  const waiting = connections === undefined ? null : waitingOnFounder(connections);
  const email = useQuery(emailStatusQuery).data;
  const printful = useQuery(printfulTokenQuery).data;
  const whop = useQuery(whopKeyQuery).data;

  const progress = setupProgress({
    email: email?.state === "set",
    neon: connected.includes("neon"),
    stripe: stripeKey.state !== "unset" && stripeKey.state !== "refused" && stripeKey.livemode,
    vercel: connected.includes("vercel"),
  });

  return (
    <Modal
      title="Setup"
      subtitle={`${progress.done} of ${progress.total} connected · ${waiting ?? progress.verdict}`}
      width="2xl"
      onClose={onClose}
    >
      <div className="space-y-3">
        <div className="text-sm leading-snug text-fg">
          Connect the accounts your team needs. Each opens a page in your browser to approve; no
          account yet, and one is made for you there, on its free plan. IdleBiz keeps the keys on
          this Mac, and no employee sees one. Skip any now: the team asks when it needs one.
        </div>
        <div className="text-sm leading-snug text-fg">
          <b>Before you start:</b> you need a live Stripe account that has finished setup, since the
          first four all connect through Stripe.
        </div>
        <Step
          done={progress.steps.stripe}
          title="Stripe · revenue"
          why="Payment links the team makes, and the real revenue that judges its bets."
        >
          <StripeKey />
        </Step>
        <Step
          done={progress.steps.vercel}
          title="Vercel · hosting"
          why="Deploys each product to a public URL, counts its visitors and points domains at it. It starts on Vercel's free Hobby plan, which is for non-commercial use only: once you charge customers you need Pro ($20 a month), which you upgrade to at Vercel."
        >
          <Connection service="vercel" />
        </Step>
        <Step
          done={progress.steps.email}
          title="Resend · email"
          why="An address the company mails customers from and reads replies at, which wake the lead. Each buyer is also mailed the way back to what they paid for, so connect it before you sell."
        >
          <EmailSetup />
        </Step>
        <Step
          done={progress.steps.neon}
          title="Neon · databases"
          why="A Postgres database for each product that keeps users or data."
        >
          <Connection service="neon" />
        </Step>
        <Step
          done={printful?.state === "set"}
          title="Printful · optional"
          why="Only for printed goods: the team lists them and Printful prints and ships each order, billed to your Printful account. Make a private token at developers.printful.com/tokens for one store, with View and manage orders."
        >
          <PrintfulToken />
        </Step>
        <Step
          done={whop?.state === "set"}
          title="Whop · optional"
          why="A second way to sell guides, courses and memberships: the team uploads them, and Whop hosts them, lets each buyer in and emails them. Finish Whop's seller setup so it can pay you out, then make an Account API key at whop.com/dashboard/developer with the Admin role. Adding it sets payments back to asking you first."
        >
          <WhopKey />
        </Step>
        {company ? <StandingSignOffs company={company} /> : null}
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className={cn("px-btn", progress.done === progress.total && "px-btn-accent")}
          >
            {progress.done === progress.total ? "Start the company" : "Done for now"}
          </button>
        </div>
      </div>
    </Modal>
  );
};
