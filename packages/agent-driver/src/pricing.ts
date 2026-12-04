import type { RunnerId } from "@repo/domain/runners";
import type { AgentUsage } from "./events.ts";
import { RUNNERS } from "./registry.ts";
import type { Rates } from "./registry.ts";

const priceTokens = (rates: Rates, usage: AgentUsage) =>
  (usage.inputTokens * rates.input +
    usage.cachedTokens * rates.cachedInput +
    usage.outputTokens * rates.output) /
  1_000_000;

/**
 * What a turn of `runner` cost in USD: what its CLI reported, else its tokens at the CLI's
 * default model's rates. A turn that read and wrote nothing cost nothing.
 */
export const priceRun = (runner: RunnerId, usage: AgentUsage) => {
  if (usage.costUsd > 0) {
    return usage.costUsd;
  }

  if (usage.inputTokens + usage.outputTokens === 0) {
    return 0;
  }

  return priceTokens(RUNNERS[runner].fallbackRates, usage);
};
