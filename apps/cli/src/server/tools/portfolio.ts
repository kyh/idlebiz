import { betGoal } from "@repo/domain/bets";
import {
  announceBet,
  killBet,
  nameProduct,
  retireProduct,
  startProduct,
} from "../company/actions.ts";
import { measureRefusal } from "../company/metrics.ts";
import { betLedger, betMark } from "../prompts/briefs.ts";
import { RefusalError } from "../refusal.ts";
import * as store from "../store/store.ts";
import { TOOL_SPECS } from "../tool-specs.ts";
import type { ToolName } from "../tool-specs.ts";
import { define, productFor } from "./define.ts";
import type { Tool } from "./define.ts";
import { owedSubscribers } from "../orders/subscribers.ts";
import { linkEntry } from "./money.ts";

export const PORTFOLIO_TOOLS = {
  read_bets: define(TOOL_SPECS.read_bets, () => betLedger(store.listBets())),
  create_product: define(TOOL_SPECS.create_product, (ctx, { name, description }) => {
    const product = startProduct({ description, name }, ctx.employee.id);

    return `Created "${product.name}" (${product.id}); its workspace is ${product.workspaceDir}. Fund work on it with open_bet and "product":"${product.id}", then delegate against that bet.`;
  }),
  name_product: define(TOOL_SPECS.name_product, (ctx, { product: named, ...draft }) => {
    const productId = productFor(ctx, named);

    if (productId === null) {
      throw new RefusalError("There is no product to name — create_product first.");
    }

    const product = nameProduct(productId, draft, ctx.employee);

    return `${product.id} is now "${product.name}": ${product.description}`;
  }),
  kill_product: define(TOOL_SPECS.kill_product, async (ctx, { slug, reason }) => {
    const owed = await owedSubscribers(slug, Date.now());

    if (owed.kind === "unread") {
      throw new RefusalError(
        `Nothing was retired: ${slug} sells a subscription, and Stripe did not say who still pays for it: ${owed.why}. Try again later, or make the case to the founder with ask_boss: they can retire it with its retire button.`,
      );
    }

    if (owed.count > 0) {
      throw new RefusalError(
        `${owed.count} ${owed.count === 1 ? "subscriber has" : "subscribers have"} paid for time on ${slug} that has not run out, so only the founder can retire it, with its retire button: make the case to them with ask_boss. Until then keep it running.`,
      );
    }

    const retired = await retireProduct(slug, reason, ctx.employee.id);

    const links = store
      .paymentLinks()
      .map(({ link }) => link)
      .filter((l) => l.productId === slug);

    const told =
      links.length === 0
        ? ""
        : ` Its payment links: ${links.map(linkEntry).join("; ")}. Each order already paid still ships, and still counts.`;

    return `Retired ${retired.name}. Its package is archived under retired/; its deploy, if any, is still live until someone takes it down.${told}`;
  }),
  open_bet: define(TOOL_SPECS.open_bet, (ctx, { product, ...bet }) => {
    const productId = productFor(ctx, product);

    if (productId === null) {
      throw new RefusalError("There is no product to bet on — create_product first.");
    }

    const wager = bet.metric === "users" ? { ...bet, landingPath: bet.landingPath ?? null } : bet;
    const opened = store.openBet({ ...wager, productId });
    announceBet(opened);

    return `Opened "${opened.title}" (${opened.id}). ${betMark(opened)} Delegate work to it with "bet":"${opened.id}"; idle teammates pick it up on their own.`;
  }),
  measure_bet: define(TOOL_SPECS.measure_bet, (_ctx, { slug }) => {
    const named = store.getBet(slug);

    const refusal =
      named?.state.kind === "open"
        ? measureRefusal(named, store.getProduct(named.productId))
        : null;

    if (refusal !== null) {
      throw new RefusalError(refusal);
    }

    const bet = store.measureBet(slug, Date.now());
    announceBet(bet);

    return `"${bet.title}" is measuring: no more work is spent on it, and it has ${bet.windowHours}h to bring in ${betGoal(bet)}.`;
  }),
  kill_bet: define(TOOL_SPECS.kill_bet, (_ctx, { slug, reason }) => {
    const killed = killBet(slug, reason);

    return `Killed "${killed.title}". Its remaining budget is free for the next bet.`;
  }),
} satisfies Partial<Record<ToolName, Tool>>;
