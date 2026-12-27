/**
 * The founder's own Stripe key as the renderer sees it: enough to tell which key it is, never the
 * key. `refused` can't read the charges, so counts no revenue; `no-invoices` can't read whose a
 * subscription's charges are, so counts them for the company alone.
 */
export type StripeKeyStatus =
  | { state: "unset" }
  | { state: "set" | "refused" | "no-invoices"; last4: string; livemode: boolean };

/** What a Stripe key that falls short costs the company, and what mends it. */
export const STRIPE_KEY_TROUBLE = {
  "no-invoices":
    "IdleBiz can't see which product a subscription payment is for: give this key Read on Invoices at Stripe.",
  refused:
    "IdleBiz can't count any revenue: give this key Read on Charges at Stripe, or reconnect if it is gone there.",
} as const;

/** The founder's Printful token as the renderer sees it: its last four and the store it sells through. */
export type PrintfulTokenStatus =
  | { state: "unset" }
  | { state: "set"; last4: string; store: string };

/** The company's email as the renderer sees it: who it sends as and where customers write; `no-sender` while its account is connected and neither is said. */
export type EmailStatus =
  | { state: "unset" }
  | { state: "no-sender" }
  | { state: "set"; from: string; inbox: string | null };

/** The founder's Whop key as the renderer sees it: its last four, the account it sells as and whether that is in Whop's sandbox, never the key. */
export type WhopKeyStatus =
  | { state: "unset" }
  | { state: "set" | "refused"; last4: string; account: string; sandbox: boolean };

/** The latest production deployment of the bound Vercel project. */
interface VercelDeployment {
  url: string;
  state: string;
  createdAt: number;
}

/**
 * What asking Vercel for a bound project's latest deploy found. A refused token
 * is told apart from "nothing deployed": it silently stops every read of the
 * product, so the founder has to see it to reconnect.
 */
export type DeployRead =
  | { kind: "deployed"; deployment: VercelDeployment }
  | { kind: "none" }
  | { kind: "refused" };

export interface ProductStatus {
  /** PRODUCT.md `entry:` value (path or URL), if the team wrote one. */
  entry: string | null;
  /** Null when the product is bound to no Vercel project. */
  deploy: DeployRead | null;
}
