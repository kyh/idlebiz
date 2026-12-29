import { api } from "#/renderer/api.ts";
import { ConfirmLink } from "#/renderer/ui/confirm-link.tsx";
import {
  betGoal,
  betMoney,
  betProgress,
  betVerdict,
  isClosed,
  ledgerOrder,
} from "@repo/domain/bets";
import type { Bet } from "@repo/domain/bets";
import { cn } from "cn";

const BetRow = ({ bet }: { bet: Bet }) => {
  const live = !isClosed(bet);

  const kill = async () => {
    await api.bets.kill({ betId: bet.id, reason: "the founder called it" });
  };

  return (
    <div className="px-inset p-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-sm text-fg">🎲 {bet.title}</span>
        <span
          className={cn(
            "px-badge shrink-0",
            bet.state.kind === "won" || bet.state.kind === "open" ? "px-hot" : "px-quiet",
          )}
        >
          {bet.state.kind}
        </span>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-fg-dim">{bet.hypothesis}</p>
      <p className="mt-1 text-xs text-fg-dim">
        {bet.claim.metric === "users"
          ? `counts visitors landing on ${bet.claim.landingPath}`
          : `counts USD payments made for bet ${bet.id}`}
      </p>
      <div className="mt-1 flex items-baseline justify-between gap-2 text-xs text-fg-dim">
        <span className="min-w-0 truncate" title={betVerdict(bet)}>
          {betGoal(bet)} ({betProgress(bet)}) · {betMoney(bet)} · {betVerdict(bet)}
        </span>
        {live ? <ConfirmLink label="kill" confirmLabel="kill it" onConfirm={kill} /> : null}
      </div>
    </div>
  );
};

/** Live bets first, then verdicts newest first. */
export const BetList = ({ bets }: { bets: Bet[] }) => {
  if (bets.length === 0) {
    return (
      <div className="text-sm text-fg-dim">
        No bets yet — with autopilot on, the lead opens the first one.
      </div>
    );
  }

  return ledgerOrder(bets).map((b) => <BetRow key={b.id} bet={b} />);
};
