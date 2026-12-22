import { writeFileSync } from "node:fs";
import path from "node:path";
import type { WhopOffer } from "../whop/offer-record.ts";

export const WHOP_KEY = "whop_founder_key_0000000wxyz";
export const WHOP_ACCOUNT = "biz_acme";
export const WHOP_URL = "https://whop.com/checkout/plan_1";

/** Saves the founder's Whop key and its account on the save at `root`. */
export const connectWhop = (root: string) => {
  writeFileSync(path.join(root, "vault.json"), JSON.stringify({ WHOP_API_KEY: WHOP_KEY }));
  writeFileSync(
    path.join(root, "whop-account.json"),
    JSON.stringify({ id: WHOP_ACCOUNT, title: "Acme Guides" }),
  );
};

/** The offer sell_on_whop keeps for "The guide" at $19 on Acme. */
export const GUIDE_OFFER: WhopOffer = {
  betId: null,
  cents: 1900,
  createdAt: 1,
  every: null,
  id: "plan_1",
  livemode: true,
  name: "The guide",
  productId: "acme",
  state: { kind: "selling" },
  url: WHOP_URL,
  whopProductId: "prod_1",
};
