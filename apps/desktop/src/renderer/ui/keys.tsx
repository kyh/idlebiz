import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { api } from "#/renderer/api.ts";
import {
  neonKeyQuery,
  printfulTokenQuery,
  queryClient,
  stripeKeyQuery,
  useStripeKey,
  vercelTokenQuery,
  whopKeyQuery,
} from "#/renderer/state/queries.ts";
import { Held, KeyEntry, UnreadStatus } from "#/renderer/ui/key-entry.tsx";

const SHORT_KEY = {
  "no-invoices":
    "Stripe won't let this key read invoices, so subscription money counts for no product or bet — grant it Read on Invoices, or paste a key over it.",
  refused:
    "Stripe won't let this key read charges, so no revenue is counted — grant it Read on Charges, or paste a key over it.",
};

const saveStripeKey = async (key: string) => {
  await api.stripe.saveKey({ key });
  await queryClient.invalidateQueries({ queryKey: stripeKeyQuery.queryKey });
};

const removeStripeKey = async () => {
  await api.stripe.removeKey();
  await queryClient.invalidateQueries({ queryKey: stripeKeyQuery.queryKey });
};

/** The founder's Stripe key, which the team charges with and revenue is read with. */
export const StripeKey = () => {
  const status = useStripeKey();

  return (
    <div className="space-y-2">
      {status.state === "unset" ? null : (
        <Held remove={removeStripeKey} what="key">
          {status.state === "refused" ? "✗" : "✓"} key …{status.last4}
          <span className={cn("px-badge ml-2", status.livemode ? "text-ok" : "text-warn")}>
            {status.livemode ? "live" : "test"}
          </span>
        </Held>
      )}
      {status.state === "refused" || status.state === "no-invoices" ? (
        <div role="alert" className="text-xs text-danger">
          {SHORT_KEY[status.state]}
        </div>
      ) : null}
      <KeyEntry
        held={status.state !== "unset"}
        label="Stripe secret key"
        placeholder="sk_… or rk_…"
        save={saveStripeKey}
        what="key"
      />
    </div>
  );
};

const savePrintfulToken = async (token: string) => {
  await api.printful.saveToken({ token });
  await queryClient.invalidateQueries({ queryKey: printfulTokenQuery.queryKey });
};

const removePrintfulToken = async () => {
  await api.printful.removeToken();
  await queryClient.invalidateQueries({ queryKey: printfulTokenQuery.queryKey });
};

/** The founder's Printful token, which sends paid orders to print. */
export const PrintfulToken = () => {
  const { data: status, error } = useQuery(printfulTokenQuery);

  return (
    <div className="space-y-2">
      {status === undefined ? <UnreadStatus error={error} what="Printful token" /> : null}
      {status?.state === "set" ? (
        <Held remove={removePrintfulToken} what="token">
          ✓ token …{status.last4} · {status.store}
        </Held>
      ) : null}
      <KeyEntry
        held={status?.state === "set"}
        label="Printful private token"
        placeholder="Private token"
        save={savePrintfulToken}
        what="token"
      />
    </div>
  );
};

const saveNeonKey = async (key: string) => {
  await api.neon.saveKey({ key });
  await queryClient.invalidateQueries({ queryKey: neonKeyQuery.queryKey });
};

const removeNeonKey = async () => {
  await api.neon.removeKey();
  await queryClient.invalidateQueries({ queryKey: neonKeyQuery.queryKey });
};

/** The founder's Neon key, which gives each product a Postgres database of its own. */
export const NeonKey = () => {
  const { data: status, error } = useQuery(neonKeyQuery);

  return (
    <div className="space-y-2">
      {status === undefined ? <UnreadStatus error={error} what="Neon key" /> : null}
      {status?.state === "set" ? (
        <Held remove={removeNeonKey} what="key">
          ✓ key …{status.last4}
        </Held>
      ) : null}
      <KeyEntry
        held={status?.state === "set"}
        label="Neon API key"
        placeholder="Organization API key"
        save={saveNeonKey}
        what="key"
      />
    </div>
  );
};

const saveWhopKey = async (key: string) => {
  await api.whop.saveKey({ key });
  await queryClient.invalidateQueries({ queryKey: whopKeyQuery.queryKey });
};

const removeWhopKey = async () => {
  await api.whop.removeKey();
  await queryClient.invalidateQueries({ queryKey: whopKeyQuery.queryKey });
};

/** The founder's Whop key, which puts courses, downloads and memberships up for sale there. */
export const WhopKey = () => {
  const { data: status, error } = useQuery(whopKeyQuery);
  const held = status !== undefined && status.state !== "unset";

  return (
    <div className="space-y-2">
      {status === undefined ? <UnreadStatus error={error} what="Whop key" /> : null}
      {held ? (
        <Held remove={removeWhopKey} what="key">
          {status.state === "set" ? "✓ " : ""}key …{status.last4} · {status.account}
          {status.sandbox ? " · sandbox, no real money" : ""}
        </Held>
      ) : null}
      {status?.state === "refused" ? (
        <div role="alert" className="text-xs text-danger">
          Whop turned this key away, so its sales go unread. Paste a new one over it.
        </div>
      ) : null}
      <KeyEntry
        held={held}
        label="Whop API key"
        placeholder="Account API key"
        save={saveWhopKey}
        what="key"
      />
    </div>
  );
};

const saveVercelToken = async (token: string) => {
  await api.vercel.saveCompanyToken({ token });
  await queryClient.invalidateQueries({ queryKey: vercelTokenQuery.queryKey });
};

/** The company's Vercel token, which deploys every product without one of its own. */
export const VercelToken = () => {
  const { data: status, error } = useQuery(vercelTokenQuery);

  return (
    <div className="space-y-2">
      {status === undefined ? <UnreadStatus error={error} what="Vercel token" /> : null}
      {status?.state === "set" ? (
        <div className="text-sm text-fg">✓ token …{status.last4}</div>
      ) : null}
      <KeyEntry
        held={status?.state === "set"}
        label="Vercel token"
        placeholder="Vercel token"
        save={saveVercelToken}
        what="token"
      />
    </div>
  );
};
