---
name: checking-who-paid
description: How a product's own server checks that a buyer paid before it unlocks or hands over anything bought through create_payment_link, with a Next.js route to copy. Use it whenever you build a paid unlock, a paid download or anything else gated on a purchase.
---

# Checking who paid

A product hands a buyer what they paid for only once its own server has checked their checkout
with Stripe, never on the browser's word. Your standing instructions win wherever this differs
from them: every tool named here is described there.

## The recipe

Make the link with create_payment_link's `afterPaymentUrl` set to a server route of the product's
own on its production domain (`https://<its domain>/unlock`), deployed first. Each buyer who pays lands there with `session_id`, their checkout session's id, and the route asks Stripe about that session with the product's own key: only `payment_status` `"paid"` on the id create_payment_link answered with unlocks, since anyone can type a `session_id`. That key is the founder's to make: hand them an ask_boss action to create it (Stripe dashboard → Developers → API keys → Create restricted key, in live mode unless create_payment_link said Stripe is in test mode; start from no permissions, set only Checkout Sessions to Read, then Create key) and send it back, then keep it with set_env as `STRIPE_CHECKOUT_READ_KEY`. set_env refuses IdleBiz's own Stripe key and any secret key (`sk_`). Make `UNLOCK_SIGNING_SECRET` yourself (`openssl rand -base64 32`) and keep it with set_env too. Only server code reads either: never a page, the browser or a file. Ask Stripe once per purchase: its reads count against the founder's whole account (about 500 per sale, 10,000 a month at least) alongside the app's own revenue count, so the route signs a cookie once Stripe says paid and each later request checks that signature on the server alone. A bank debit can take days to clear: Stripe then answers `"unpaid"` on a complete session, so the route keeps that session in a signed `processing` cookie and the game tells the buyer their payment is clearing and to open `/unlock` again later. A Stripe 429 or 5xx means ask again later, never "not paid". A static site needs one server route for this (a Next.js route handler, or a Vercel Function in `api/`). In Next.js:

## The route, in Next.js

```ts
// lib/purchase.ts: server code only
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

const PAYMENT_LINK = "plink_..."; // the id create_payment_link answered with
export const COOKIE = "purchase";

export type Checkout = "paid" | "processing" | "retry" | "refused";

export async function checkout(sessionId: string): Promise<Checkout> {
  const res = await fetch(
    "https://api.stripe.com/v1/checkout/sessions/" + encodeURIComponent(sessionId),
    {
      cache: "no-store",
      headers: { Authorization: "Bearer " + process.env.STRIPE_CHECKOUT_READ_KEY },
    },
  ).catch(() => null);
  if (res?.status === 404) return "refused";
  if (res === null || !res.ok) return "retry";
  const session = await res.json();
  if (session.payment_link !== PAYMENT_LINK) return "refused";
  if (session.payment_status === "paid") return "paid";
  return session.status === "complete" ? "processing" : "refused";
}

function sign(value: string): string {
  const secret = process.env.UNLOCK_SIGNING_SECRET;
  if (!secret) throw new Error("UNLOCK_SIGNING_SECRET is not set");
  return createHmac("sha256", secret)
    .update(PAYMENT_LINK + "." + value)
    .digest("base64url");
}

// "<state>.<session id>.<signature>"
export function sandbox(state: "paid" | "processing", sessionId: string): string {
  return state + "." + sessionId + "." + sign(state + "." + sessionId);
}

export function opened(cookie: string | undefined): { state: string; sessionId: string } | null {
  const [state, sessionId, signature] = (cookie ?? "").split(".");
  if (!state || !sessionId || !signature) return null;
  const expected = Buffer.from(sign(state + "." + sessionId));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return { sessionId, state };
}

export async function unlocked(): Promise<boolean> {
  return opened((await cookies()).get(COOKIE)?.value)?.state === "paid";
}

// app/unlock/route.ts
import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, checkout, opened, sandbox } from "../../lib/purchase";

export async function GET(req: NextRequest) {
  const held = opened(req.cookies.get(COOKIE)?.value);
  const sessionId = req.nextUrl.searchParams.get("session_id") ?? held?.sessionId;
  if (held?.state === "paid" || !sessionId) return NextResponse.redirect(new URL("/", req.url));
  const found = await checkout(sessionId);
  const res = NextResponse.redirect(new URL(found === "paid" ? "/" : "/?unlock=" + found, req.url));
  if (found === "refused") {
    res.cookies.delete(COOKIE);
  } else {
    res.cookies.set(COOKIE, sandbox(found === "paid" ? "paid" : "processing", sessionId), {
      httpOnly: true,
      maxAge: 31_536_000,
      sameSite: "lax",
      secure: true,
    });
  }
  return res;
}
```

Whatever serves the paid part asks `unlocked()` on the server; hiding it in the browser alone unlocks it for anyone who looks. The home page reads `?unlock=`: `processing` says the payment is clearing, `retry` that Stripe was busy (open `/unlock` again either way), `refused` that no purchase on this link was found. A paid `session_id`, and the cookie, are keys to that purchase: anyone who has one unlocks, which is why the route redirects at once, taking the id out of the address bar, and nothing may show, log or link it. Where the product has sign-in or a database of its own, tie each purchase to one buyer: record a session id when it is first claimed and refuse it for anyone else, or check the session's `customer_details.email` against the signed-in user's.
