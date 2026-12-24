/**
 * The founder's own Stripe key as the renderer sees it: enough to tell which key it is, never the
 * key. `refused` can't read the charges, so counts no revenue; `no-invoices` can't read whose a
 * subscription's charges are, so counts them for the company alone.
 */
export type StripeKeyStatus =
  | { state: "unset" }
  | { state: "set" | "refused" | "no-invoices"; last4: string; livemode: boolean };

/** The founder's Printful token as the renderer sees it: its last four and the store it sells through. */
export type PrintfulTokenStatus =
  | { state: "unset" }
  | { state: "set"; last4: string; store: string };

/** The company's email as the renderer sees it: who it sends as and where customers write, never the key. */
export type EmailStatus =
  | { state: "unset" }
  | { state: "set"; last4: string; from: string; inbox: string | null };

/** The founder's Neon key as the renderer sees it: its last four, never the key. */
export type NeonKeyStatus = { state: "unset" } | { state: "set"; last4: string };

/** The founder's Whop key as the renderer sees it: its last four, the account it sells as and whether that is in Whop's sandbox, never the key. */
export type WhopKeyStatus =
  | { state: "unset" }
  | { state: "set"; last4: string; account: string; sandbox: boolean }
  | { state: "refused"; last4: string; account: string; sandbox: boolean };

/** The founder's Vercel token as the renderer sees it: its last four, never the token. */
export type VercelTokenStatus = { state: "unset" } | { state: "set"; last4: string };

/** A Vercel project the founder can bind the company to. */
export interface VercelProject {
  id: string;
  name: string;
  teamId?: string;
  /** Its team's name, which tells it from a same-named project elsewhere. */
  teamName?: string | undefined;
}

/**
 * What listing a token's Vercel projects found. A token Vercel refuses, or none
 * at all, is told apart from Vercel being out of reach: only the first needs a
 * new token.
 */
export type VercelListing =
  | { kind: "loaded"; account: string | undefined; projects: VercelProject[] }
  | { kind: "refused" }
  | { kind: "unreachable"; reason: string };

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
