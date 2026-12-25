import { useChat } from "../chat/store";
import { agentKey, type NoticeOpen } from "../chat/types";
import { heldKey } from "../hub/machines";
import { useDesk } from "../hub/store";
import { needsMoved, openNeed, useNeedsYou } from "../needs/store";
import { waits } from "../needs/waiting";
import { focusMainWindow } from "../platform";
import { openAgent } from "../rooms/AgentPanel";
import { openLink } from "../shell/links";
import { openTarget } from "../shell/navigate";
import { useUi } from "../shell/ui";
import type { Place } from "../unread/places";
import { webAddress, type Ringing } from "./alarm";

/** A notification, as far as opening it goes: the agent that sent it, the
 *  message it is in your conversation with them, and where it says Open
 *  goes. */
export interface Openable {
  agentKey: string;
  messageId?: string;
  open?: NoticeOpen;
  /** The item of your Needs you list it pops up, and the hub keeping it. */
  needs?: { hubId: string; id: string };
}

/** Where `n`'s Open goes, as this computer can take you: its web address,
 *  the session or room it names when this computer has it, else the
 *  agent's conversation. */
export const openingOf = (n: Openable): NoticeOpen | { agent: string } => {
  const { open } = n;
  if (open && "url" in open && webAddress(open.url)) return open;
  const session = open && "session" in open ? heldKey(useDesk.getState().sessions, open.session) : null;
  if (session) return { session };
  if (open && "room" in open && useDesk.getState().rooms[open.room]) return open;
  return { agent: n.agentKey };
};

/** Whether agent `key` is on your roster still. */
const onRoster = (key: string): boolean => useChat.getState().roster.some((a) => agentKey(a) === key);

const forward = (): void => void focusMainWindow().catch(() => undefined);

/** Opens your Needs you list's item `id` on hub `hubId`, once its hub is
 *  read again: not one settled since, nor one a list read well no longer
 *  has. */
const openItem = async (hubId: string, id: string): Promise<boolean> => {
  const hub = useChat.getState().hubs.find((h) => h.id === hubId);
  if (hub) await needsMoved(hub);
  const { items, reads } = useNeedsYou.getState();
  const item = items[hubId]?.find((x) => x.id === id);
  if (item ? !waits(item) : reads[hubId] === null) return false;
  forward();
  openNeed(hubId, id);
  return true;
};

/** Opens `n`: the item of your Needs you list it pops up, its web address
 *  as a chat's links open, else Desk's main window at its session, its
 *  room, or its message in the agent's conversation. Whether it went
 *  anywhere: not to an item settled since, nor an agent gone from your
 *  roster. It never runs or approves anything. */
export async function openNotice(n: Openable): Promise<boolean> {
  if (n.needs) return openItem(n.needs.hubId, n.needs.id);
  const to = openingOf(n);
  if ("url" in to) {
    openLink(to.url);
    return true;
  }
  if ("agent" in to && !onRoster(to.agent)) return false;
  forward();
  if ("session" in to) openTarget({ kind: "session", sessionId: to.session });
  else if ("room" in to) openTarget({ kind: "room", roomId: to.room, threadId: null });
  else openAgent(to.agent);
  const { messageId } = n;
  if (!("agent" in to) || !messageId) return true;
  useUi.getState().setFlash(messageId);
  const chat = useChat.getState();
  if (!chat.histories[to.agent]?.messages.some((m) => m.id === messageId)) void chat.showAround(to.agent, messageId).catch(() => undefined);
  return true;
}

/** Opens `place` in Desk's main window, while Desk still has it: its
 *  session, room or thread, or DM. Whether it did. */
export function openPlace(place: Place): boolean {
  const { sessions, rooms } = useDesk.getState();
  switch (place.kind) {
    case "session": {
      const key = heldKey(sessions, place.session);
      if (!key) return false;
      forward();
      openTarget({ kind: "session", sessionId: key });
      return true;
    }
    case "room":
    case "thread":
      if (!rooms[place.room]) return false;
      forward();
      openTarget({ kind: "room", roomId: place.room, threadId: place.kind === "thread" ? place.thread : null });
      return true;
    case "dm":
    case "dm-thread": {
      const key = `${place.hub}/${place.agent}`;
      if (!onRoster(key)) return false;
      forward();
      openAgent(key);
      return true;
    }
    default:
      forward();
      return true;
  }
}

/** Opens what popup `r` is about: a notification where it says, a
 *  heads-up's place, else its agent's conversation. Whether it went
 *  anywhere: what is gone opens nothing. */
export const openRinging = (r: Ringing): Promise<boolean> => {
  if (r.notice) {
    const { hubId, needs, messageId, open } = r.notice;
    return openNotice({ agentKey: r.agentKey, messageId, ...(open ? { open } : {}), ...(needs ? { needs: { hubId, id: needs } } : {}) });
  }
  if (r.place) return Promise.resolve(openPlace(r.place));
  if (!onRoster(r.agentKey)) return Promise.resolve(false);
  forward();
  openAgent(r.agentKey);
  return Promise.resolve(true);
};
