/** Every rule that holds a signed tool's call for the founder. A saved ask names one, so retiring one breaks the saves still asking under it. */
export const HOLD_RULE_IDS = ["deploy", "payments", "email"] as const;

export type HoldRuleId = (typeof HOLD_RULE_IDS)[number];

const HOLD_RULES = {
  deploy: "Deploy the product to a live, public URL.",
  email: "Send email as the company to people outside it.",
  payments: "Move real money or change records in your Stripe or Whop account.",
} satisfies Record<HoldRuleId, string>;

const STANDING_RISKS = {
  email:
    "A run that reads a page or an email telling it what to write can mail anyone as your company. Resend can close an account that sends spam.",
  deploy:
    "A run that reads a page or an email telling it what to ship can put it live under your Vercel account.",
  payments:
    "A run that reads a page or an email telling it what to sell can put it up for sale on your Stripe or Whop account. Either can close an account over a sale it forbids.",
} satisfies Record<HoldRuleId, string>;

/** What a standing sign-off on `rule` lets through unread. */
export const standingRisk = (rule: HoldRuleId) => STANDING_RISKS[rule];

/** What the founder signs for by approving: exactly the action shown, once. */
export const APPROVAL_SCOPE = "Approving covers exactly this, once.";

/** What the card says a held ask's rule holds. */
export const describeRule = (rule: HoldRuleId) => HOLD_RULES[rule];

const HIDDEN = /[\p{Cc}\p{Cf}⏎]/gu;

/** A held ask's key as its card shows it: every control or format character named, none obeyed. */
export const shownKey = (key: string) =>
  key.replaceAll(HIDDEN, (char) =>
    char === "\n"
      ? "⏎\n"
      : `⟨U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );
