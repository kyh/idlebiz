/** The windows the HUD opens over the office; at most one is up at a time. */
export type Overlay =
  | { kind: "ships" }
  | { kind: "company" }
  | { kind: "inbox" }
  | { kind: "teams" }
  | { kind: "budget" }
  | { kind: "settings" }
  | { kind: "setup" }
  | { kind: "vercel"; productId: string | null };
