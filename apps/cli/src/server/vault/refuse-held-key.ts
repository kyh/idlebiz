import { RefusalError } from "../refusal.ts";
import { holdsStripeSecretKey } from "../stripe/api.ts";
import { heldKeyIn } from "./vault.ts";

/**
 * Refuse what the founder typed for the team (the room, an answer, an action's reply) when it
 * holds a key IdleBiz itself uses: every run reads those, and the prompts carry them out.
 */
export const refuseHeldKey = (text: string) => {
  const held = heldKeyIn(text);

  if (held !== null) {
    throw new RefusalError(
      `Nothing was sent: that holds IdleBiz's own ${held}, which never leaves IdleBiz, and your team reads what you send. IdleBiz already uses it for them; a key goes in where IdleBiz asks for it (the Setup window, a product's Vercel button).`,
    );
  }

  if (holdsStripeSecretKey(text)) {
    throw new RefusalError(
      "Nothing was sent: that holds a Stripe secret key (sk_), which can charge, refund and pay out on your whole account, and your team reads what you send. A Stripe key the team asks for is a restricted one (rk_): Create restricted key in Stripe's dashboard, start from no permissions, and grant only what they named.",
    );
  }
};
