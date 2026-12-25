import { useChat } from "../chat/store";
import type { NoticeOpen } from "../chat/types";
import { useDesk } from "../hub/store";
import { focusMainWindow } from "../platform";
import { openAgent } from "../rooms/AgentPanel";
import { openLink } from "../shell/links";
import { openTarget } from "../shell/navigate";
import { useUi } from "../shell/ui";
import { openNeed } from "../needs/store";
import { heldKey } from "../hub/machines";
import { webAddress } from "./alarm";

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

/** Opens `n`: the item of your Needs you list it pops up, its web address
 *  as a chat's links open, else Desk's main window at its session, its
 *  room, or its message in the agent's conversation.
 *  It never runs or approves anything. */
export function openNotice(n: Openable): void {
  if (n.needs) {
    void focusMainWindow().catch(() => undefined);
    return openNeed(n.needs.hubId, n.needs.id);
  }
  const to = openingOf(n);
  if ("url" in to) return openLink(to.url);
  void focusMainWindow().catch(() => undefined);
  if ("session" in to) return openTarget({ kind: "session", sessionId: to.session });
  if ("room" in to) return openTarget({ kind: "room", roomId: to.room, threadId: null });
  openAgent(to.agent);
  const { messageId } = n;
  if (!messageId) return;
  useUi.getState().setFlash(messageId);
  const chat = useChat.getState();
  if (!chat.histories[to.agent]?.messages.some((m) => m.id === messageId)) void chat.showAround(to.agent, messageId).catch(() => undefined);
}
