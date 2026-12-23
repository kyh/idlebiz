import type { BlockedAsk } from "@repo/domain/domain";
import { heldFor } from "../company/connections.ts";

/** The first thing a run asks the founder is the one they answer; later asks in the same run are dropped. */
export interface AskBox {
  /**
   * False when the run had already asked, and this ask was dropped. `refused` is the credential a
   * vendor turned away, when that is why it asks: the vault may hold another by now.
   */
  raise: (ask: BlockedAsk, refused?: string) => boolean;
  current: () => BlockedAsk | null;
}

export const askBox = (onFirst: (ask: BlockedAsk) => void): AskBox => {
  let first: BlockedAsk | null = null;

  return {
    current: () => first,
    raise: (ask, refused) => {
      if (first !== null) {
        return false;
      }

      first = ask.type === "integration" ? { ...ask, held: heldFor(ask, refused) } : ask;
      onFirst(ask);

      return true;
    },
  };
};
