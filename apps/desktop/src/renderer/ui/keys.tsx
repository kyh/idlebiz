import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { api } from "#/renderer/api.ts";
import {
  printfulTokenQuery,
  queryClient,
  stripeKeyQuery,
  useStripeKey,
  whopKeyQuery,
} from "#/renderer/state/queries.ts";
import { Connection } from "#/renderer/ui/connection.tsx";
import { Held, KeyEntry, UnreadStatus } from "#/renderer/ui/key-entry.tsx";

const SHORT_KEY = {
  "no-invoices":
    "IdleBiz can't see which product a subscription payment is for: give this key Read on Invoices at Stripe.",
  refused:
    "IdleBiz can't count any revenue: give this key Read on Charges at Stripe, or reconnect if it is gone there.",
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
          {SHORT_KEY[status.state]}{" "}
          <button
            type="button"
            onClick={() => window.open("https://dashboard.stripe.com/apikeys", "_blank")}
            className="px-link"
          >
            Open Stripe&apos;s API keys
          </button>
        </div>
      ) : null}
      <Connection service="stripe" />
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
