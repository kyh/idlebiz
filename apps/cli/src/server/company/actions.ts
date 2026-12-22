import * as store from "../store/store.ts";
import { publishActivity } from "./activity.ts";
import { postToRoom } from "./room.ts";
import { switchOffRetiredLinks } from "../stripe/retired-links.ts";
import { betNews } from "../prompts/briefs.ts";
import type { Bet } from "@repo/domain/bets";
import { isOutOfBudget } from "@repo/domain/domain";
import type { Company, Employee, ProductDraft, Task } from "@repo/domain/domain";
import { RefusalError } from "../refusal.ts";

export const announceBet = (bet: Bet) => {
  publishActivity({
    kind: "bet.changed",
    message: bet.title,
    payload: { betId: bet.id, state: bet.state },
  });
  postToRoom({ kind: "office" }, betNews(bet));
};

/** Give up on a live bet, from the lead's tool or the founder's panel. */
export const killBet = (betId: string, reason: string) => {
  const killed = store.killBet(betId, reason, Date.now());
  announceBet(killed);

  return killed;
};

/** Start a product, from the lead's tool or the founder's panel. */
export const startProduct = (input: ProductDraft, by: string | null) => {
  const product = store.createProduct(input);
  publishActivity({
    employeeId: by,
    kind: "product.created",
    message: product.name,
    payload: { productId: product.id },
  });
  postToRoom(
    by === null ? { kind: "founder" } : { id: by, kind: "employee" },
    `🆕 New product: ${product.name} — ${product.description}`,
  );

  return product;
};

/** The lead names a product once they know what it is, most often the first one of a company with no pitch. */
export const nameProduct = (productId: string, named: ProductDraft, by: Employee) => {
  const product = store.nameProduct(productId, named);
  publishActivity({
    employeeId: by.id,
    kind: "product.named",
    message: product.name,
    payload: { productId: product.id },
  });
  postToRoom(
    { kind: "office" },
    `🏷 ${by.name} named the product: ${product.name} — ${product.description}`,
  );

  return product;
};

/** Turn autopilot on or off, from the HUD or the tray. */
export const setAutopilot = (on: boolean) => {
  if (on && isOutOfBudget(store.requireCompany())) {
    throw new RefusalError("Out of budget — raise the cap in Budget first.");
  }

  const company = store.setAutopilot(on);
  publishActivity({ kind: "autopilot.changed", payload: { on } });

  return company;
};

export const ship = (
  task: Task,
  at: { runId: string; taskId: string; employeeId: string },
  summary: string,
) => {
  const message = (summary || "shipped work").slice(0, 200);
  store.recordShip(task.productId, message);
  publishActivity({ ...at, kind: "ship", message });
  const ships = store.getCompany()?.ships ?? 0;

  if (ships > 0 && ships % 10 === 0) {
    postToRoom({ kind: "office" }, `🎉 Milestone: ${ships} things shipped — keep going!`);
  }
};

/** Pause autopilot at the cap; running turns finish and report their cost. */
export const haltForBudget = (company: Company) => {
  if (!company.autopilot) {
    return;
  }

  store.setAutopilot(false);
  publishActivity({
    kind: "budget.exhausted",
    payload: { budget: company.budget, spentUsd: company.spentUsd },
  });
};

/**
 * Retire a product and everything riding on it, then switch off its payment links. The
 * retirement never waits on Stripe, only the answer does. `by` is the lead who called it; null
 * is the founder.
 */
export const retireProduct = async (productId: string, reason: string, by: string | null) => {
  const product = store.requireProduct(productId);

  for (const bet of store.killProduct(productId, reason, by)) {
    announceBet(bet);
  }

  postToRoom(
    by === null ? { kind: "founder" } : { id: by, kind: "employee" },
    `🪦 Retired ${product.name} — ${reason}`,
  );
  publishActivity({
    employeeId: by,
    kind: "product.killed",
    message: product.name,
    payload: { productId, reason },
  });
  await switchOffRetiredLinks();

  return product;
};
