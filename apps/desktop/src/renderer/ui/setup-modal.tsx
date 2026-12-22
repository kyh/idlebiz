import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  emailStatusQuery,
  neonKeyQuery,
  printfulTokenQuery,
  useCompany,
  useStripeKey,
  vercelTokenQuery,
  whopKeyQuery,
} from "#/renderer/state/queries.ts";
import { EmailSetup } from "#/renderer/ui/email-setup.tsx";
import { Modal } from "#/renderer/ui/modal.tsx";
import { NeonKey, PrintfulToken, StripeKey, VercelToken, WhopKey } from "#/renderer/ui/keys.tsx";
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
  const vercel = useQuery(vercelTokenQuery).data;
  const email = useQuery(emailStatusQuery).data;
  const neon = useQuery(neonKeyQuery).data;
  const printful = useQuery(printfulTokenQuery).data;
  const whop = useQuery(whopKeyQuery).data;

  const progress = setupProgress({
    email: email?.state === "set",
    neon: neon?.state === "set",
    stripe: stripeKey.state === "set" && stripeKey.livemode,
    vercel: vercel?.state === "set",
  });

  return (
    <Modal
      title="Setup"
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
          why="Deploys each product to a public URL, counts its visitors and points domains at it. Vercel's free Hobby plan is for non-commercial use only, so a company that charges needs its Pro plan ($20 a month). Make a token at vercel.com/account/tokens."
        >
          <VercelToken />
        </Step>
        <Step
          done={progress.steps.stripe}
          title="Stripe · revenue"
          why="Payment links the team makes, and the real revenue that judges its bets. A live key; a restricted one needs Write on Payment Links and Read on Charges and Checkout Sessions, Write on Shipping Rates to sell prints, and Write on Subscriptions and Customer portal with Read on Invoices to sell subscriptions."
        >
          <StripeKey />
        </Step>
        <Step
          done={progress.steps.email}
          title="Email · Resend"
          why="An address the company mails customers from and reads replies at, which wake the lead. Each buyer is also mailed the way back to what they paid for, so connect it before you sell. Verify your domain and turn on receiving at resend.com/domains, then make a Full access key at resend.com/api-keys."
        >
          <EmailSetup />
        </Step>
        <Step
          done={progress.steps.neon}
          title="Databases · Neon"
          why="A Postgres database for each product that keeps users or data. Make an organization API key in the Neon Console under Organization settings."
        >
          <NeonKey />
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
          <button type="button" onClick={onClose} className="px-btn-accent px-btn">
            {progress.done === progress.total ? "Start the company" : "Done for now"}
          </button>
        </div>
      </div>
    </Modal>
  );
};
