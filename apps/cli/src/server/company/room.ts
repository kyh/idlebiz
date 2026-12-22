import { CHAT_EVENT_TEXT } from "@repo/domain/activity";
import type { Speaker } from "@repo/domain/domain";
import * as store from "../store/store.ts";
import { publishActivity } from "./activity.ts";

/**
 * A line in the team room, the only way one is written, so the room agents read
 * and the founder's #team feed hear the same lines. The room keeps it whole, since
 * agents act on it; only the feed's event is capped. `to` names the teammate it is
 * handed to, if any.
 */
export const postToRoom = (from: Speaker, text: string, to: string | null = null) => {
  const { id } = store.postTeamMessage(from, text);
  publishActivity({
    employeeId: from.kind === "employee" ? from.id : null,
    kind: "chat",
    message: text.slice(0, CHAT_EVENT_TEXT),
    payload: { from, line: id, to },
  });
};
