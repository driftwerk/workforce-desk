import { useChat } from "../chat/store";
import { agentKey, type NoticeOpen } from "../chat/types";
import { heldKey } from "../hub/machines";
import { useDesk } from "../hub/store";
import { needsMoved, openNeed, useNeedsYou } from "../needs/store";
import { waits } from "../needs/waiting";
import { focusMainWindow } from "../platform";
import { openAgent, openInRooms } from "../rooms/AgentPanel";
import { openDmThread } from "../rooms/openThread";
import { openLink } from "../shell/links";
import { openTarget } from "../shell/navigate";
import { useUi } from "../shell/ui";
import type { MessageAt, Place } from "../unread/places";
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

/** How long Open waits for a hub to say whether an item it hasn't read
 *  yet still waits, before it opens it to be looked for there. */
export const LOOK_MS = 2_000;

/** Opens your Needs you list's item `id` on hub `hubId`: at once when its
 *  list has it waiting, read again meanwhile; once read, when it doesn't
 *  have it yet. Not one settled since, nor one this read of its list,
 *  done well, doesn't have. */
const openItem = async (hubId: string, id: string): Promise<boolean> => {
  const hub = useChat.getState().hubs.find((h) => h.id === hubId);
  const known = () => useNeedsYou.getState().items[hubId]?.find((x) => x.id === id);
  let readNow = false;
  const read = hub ? needsMoved(hub).then(() => void (readNow = useNeedsYou.getState().reads[hubId] === null)) : Promise.resolve();
  if (!known()) await Promise.race([read, new Promise((r) => setTimeout(r, LOOK_MS))]);
  const item = known();
  if (item ? !waits(item) : readNow) return false;
  forward();
  openNeed(hubId, id);
  return true;
};

/** Opens agent `key`'s DM at message `message`, flashed, read in when it
 *  isn't yet. */
const openAtMessage = (key: string, message: string): void => {
  useUi.getState().setFlash(message);
  const chat = useChat.getState();
  if (!chat.histories[key]?.messages.some((m) => m.id === message)) void chat.showAround(key, message).catch(() => undefined);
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
  if ("agent" in to && n.messageId) openAtMessage(to.agent, n.messageId);
  return true;
}

/** Opens `place` in Desk's main window, at `message` when it names one,
 *  while Desk still has it: its session, room or thread, or DM or a
 *  thread of it. Whether it did. */
export function openPlace(place: Place, message?: MessageAt): boolean {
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
      openTarget({ kind: "room", roomId: place.room, threadId: place.kind === "thread" ? place.thread : null, ...(message ? { messageId: message.id } : {}) });
      return true;
    case "dm":
    case "dm-thread": {
      const key = `${place.hub}/${place.agent}`;
      if (!onRoster(key)) return false;
      forward();
      const thread = place.kind === "dm-thread" ? place.anchor : message?.thread;
      if (thread) openDmThread(key, thread, true);
      else if (message?.conversation) {
        openInRooms(message.conversation);
        openAtMessage(message.conversation, message.id);
      } else {
        openAgent(key);
        if (message) openAtMessage(key, message.id);
      }
      return true;
    }
    default:
      return false;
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
  if (r.place) return Promise.resolve(openPlace(r.place, r.message));
  if (!onRoster(r.agentKey)) return Promise.resolve(false);
  forward();
  openAgent(r.agentKey);
  return Promise.resolve(true);
};
