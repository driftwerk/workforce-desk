import type { Need, Place, Room } from "../hub/types";
import type { Target } from "../shell/navigate";
import { sessionKeyOfItem, type OnHub } from "./needs";

const slackUrl = (place: Extract<Place, { kind: "slack" }>): string =>
  `https://slack.com/app_redirect?${new URLSearchParams({ ...(place.team ? { team: place.team } : {}), channel: place.channel })}`;

/** What opens beside the main view for an agent or session: one of this
 *  computer's sessions' card (another hub's opens nowhere here), else the
 *  agent's DM. */
export const besideOf = (item: OnHub): Target | null => {
  switch (item.who.kind) {
    case "session":
      return sessionKeyOfItem(item) ? { kind: "session", sessionId: sessionKeyOfItem(item)! } : null;
    case "agent":
    case "manager":
      return { kind: "agent", key: `${item.hubId}/${item.who.id}` };
    // Desk itself (its breaker holding new sessions) opens nowhere.
    case "desk":
      return null;
  }
};

/** A routed approval's need as the agent whose conversation holds its card
 *  (the person's boss's, when the hub says so), else as it is. */
const heldBy = <T extends OnHub & Pick<Need, "who"> & Partial<Pick<Need, "answer">>>(item: T): T => {
  const at = item.answer?.kind === "decide" ? item.answer.at : null;
  const chat = at?.kind === "routed" || at?.kind === "batch" ? at.chat : undefined;
  return chat ? { ...item, who: { ...item.who, id: chat } } : item;
};

/** Where an item opens: one of this computer's sessions in its pane or card
 *  (another hub's opens nowhere here); a room (or its thread) this computer
 *  has; Slack where the turn was; else the DM of the agent whose
 *  conversation it is in. */
export const targetOf = (item: OnHub & Pick<Need, "who" | "place"> & Partial<Pick<Need, "answer">>, rooms: Readonly<Record<string, Room>>): Target | null => {
  const dm = besideOf(heldBy(item));
  if (item.who.kind === "session" || !dm) return dm;
  switch (item.place.kind) {
    case "room":
      return rooms[item.place.room] ? { kind: "room", roomId: item.place.room, threadId: item.place.thread } : dm;
    case "slack":
      return { kind: "slack", url: slackUrl(item.place) };
    default:
      return dm;
  }
};

/** Where it was, when that isn't the DM or the session itself. */
export const placeLabel = (place: Place, rooms: Readonly<Record<string, Room>>): string | null => {
  switch (place.kind) {
    case "room":
      return rooms[place.room] ? `in ${rooms[place.room]!.name}` : "in a room on another computer";
    case "call":
      return "in a call";
    case "slack":
      return "in Slack";
    default:
      return null;
  }
};
