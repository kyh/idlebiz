import { writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { parseJson } from "@repo/domain/json";
import type { WhopOffer } from "../whop/offer-record.ts";

export const WHOP_KEY = "whop_founder_key_0000000wxyz";
export const WHOP_ACCOUNT = "biz_acme";
export const WHOP_URL = "https://whop.com/checkout/plan_1";

/** Saves the founder's Whop key and its account on the save at `root`. */
export const connectWhop = (root: string, account = WHOP_ACCOUNT) => {
  writeFileSync(path.join(root, "vault.json"), JSON.stringify({ WHOP_API_KEY: WHOP_KEY }));
  writeFileSync(
    path.join(root, "whop-account.json"),
    JSON.stringify({ id: account, title: "Acme Guides" }),
  );
};

/** What Whop answers a price's change with: how much of it there is to sell once `body` is taken. */
export const stockAfter = (body: RequestInit["body"]) =>
  Response.json(
    z
      .object({ unlimited_stock: z.boolean() })
      .transform(({ unlimited_stock: open }) => ({ stock: open ? null : 0, unlimited_stock: open }))
      .parse(parseJson(z.string().parse(body))),
  );

/** The offer sell_on_whop keeps for "The guide" at $19 on Acme. */
export const GUIDE_OFFER: WhopOffer = {
  accountId: WHOP_ACCOUNT,
  betId: null,
  cents: 1900,
  createdAt: 1,
  every: null,
  id: "plan_1",
  livemode: true,
  name: "The guide",
  opened: true,
  productId: "acme",
  state: { kind: "selling" },
  url: WHOP_URL,
  whopProductId: "prod_1",
};
