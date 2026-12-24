import { INTEGRATION_LABELS } from "@repo/domain/domain";
import type { IntegrationKind } from "@repo/domain/domain";
import type { StripeKeyStatus } from "@repo/domain/integrations";

/** What an integration ask's card promises and what its button does. */
export interface ConnectAskCopy {
  button: string;
  resumes: string;
}

const RESUMES = "Their task resumes automatically once connected.";

const stripeAskCopy = (stripeKey: StripeKeyStatus): ConnectAskCopy => {
  if (stripeKey.state === "unset") {
    return { button: "Connect Stripe", resumes: RESUMES };
  }

  const button = "Connect Stripe again";

  return stripeKey.livemode
    ? {
        button,
        resumes:
          "Their task resumes once the key can do what they need: give it that in your Stripe Dashboard, under API keys, then connect again.",
      }
    : {
        button,
        resumes:
          "Stripe is in test mode, where no charge counts: their task resumes once you connect your live account.",
      };
};

export const connectAskCopy = (
  integration: IntegrationKind,
  stripeKey: StripeKeyStatus,
): ConnectAskCopy => {
  if (integration === "stripe") {
    return stripeAskCopy(stripeKey);
  }

  return integration === "email"
    ? {
        button: "Set up email",
        resumes: "Their task resumes automatically once the company has an address.",
      }
    : {
        button: `Connect ${INTEGRATION_LABELS[integration]}`,
        resumes: RESUMES,
      };
};
