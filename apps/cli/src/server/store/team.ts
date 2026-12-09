import { appendJsonl, writeJsonFile } from "../lib/fs.ts";
import { recentShipsFile, chatFile } from "../paths.ts";
import { z } from "zod";
import type { Speaker, TeamMessage } from "@repo/domain/domain";
import { TEAM_CHAT_RING, current, nextId, recordIn, saveProduct } from "./state.ts";
import { recordCompany } from "./company.ts";
import { getProduct } from "./products.ts";

const RECENT_SHIPS = 6;
export const RecentShipsSchema = z.array(z.string());

export const recentShips = () => current().recentShips;

export const recordShip = (productId: string | null, summary: string) => {
  const active = current();
  recordCompany({ ships: active.company.ships + 1 });
  const product = productId === null ? null : getProduct(productId);

  if (product) {
    recordIn(
      active.products,
      product.id,
      { lastShipAt: Date.now(), ships: product.ships + 1 },
      saveProduct,
    );
  }

  const ships = [...active.recentShips, summary].slice(-RECENT_SHIPS);

  try {
    writeJsonFile(recentShipsFile(), ships);
  } finally {
    active.recentShips = ships;
  }
};

export const postTeamMessage = (from: Speaker, text: string) => {
  const active = current();

  const msg: Omit<TeamMessage, "id"> = {
    createdAt: Date.now(),
    from,
    text,
  };

  const ring = active.chat;
  const stored: TeamMessage = { ...msg, id: nextId("nextTeamMessageId") };
  ring.push(stored);

  if (ring.length > TEAM_CHAT_RING) {
    ring.splice(0, ring.length - TEAM_CHAT_RING);
  }

  appendJsonl(chatFile(), msg);

  return stored;
};

export const recentTeamMessages = (limit = 20) => current().chat.slice(-limit);
