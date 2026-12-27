import { useChat } from "../chat/store";
import { splitKey } from "../chat/thread";
import { agentKey, FEATURES } from "../chat/types";
import { useDesk } from "../hub/store";
import { useUi } from "../shell/ui";
import { workChannelOn } from "../threads/channels";
import { nameOf, type ThreadRef } from "../threads/list";
import { knownChannels } from "../threads/oldChannels";
import { selectThread } from "../threads/store";

/** Thread `parent` of DM `key` as the Threads view has it, where that view
 *  shows it: in Desk's main window, for an agent's own DM whose threads
 *  are helpers, or for one of its boss's old work channels. */
const inView = (key: string, parent: string): ThreadRef | null => {
  const chat = useChat.getState();
  const shown = !!chat.conversations[key]?.features?.has(FEATURES.threadsAreHelpers) || !!workChannelOn(knownChannels(key), parent);
  if (useDesk.getState().detached || !shown) return null;
  const { boss, parent: within } = splitKey(key);
  if (boss || within !== undefined) return null;
  const agent = chat.roster.find((a) => agentKey(a) === key);
  return agent ? { kind: "dm", hub: agent.hubId, agent: agent.id, parent } : null;
};

/** The words of message `id` of DM `key`, where it is loaded. */
const wordsOf = (key: string, id: string): string | undefined => {
  const s = useChat.getState();
  return (s.histories[key]?.messages.find((m) => m.id === id) ?? s.conversations[key]?.messages.find((m) => m.id === id) ?? s.starting[key]?.find((m) => m.id === id))?.content;
};

/** Opens thread `parent` of agent `agent`'s DM in the Threads view, by
 *  `named` or the start of its message; where that view doesn't show it,
 *  beside the DM in Rooms: from a grid's pane or the side panel (`inPane`),
 *  which have no room for it, the DM opens there first. */
export const openDmThread = (agent: string, parent: string, inPane = false, named?: string): void => {
  const ref = inView(agent, parent);
  if (ref) return selectThread(ref, null, named ?? nameOf(null, wordsOf(agent, parent)));
  if (inPane) {
    const chat = useChat.getState();
    if (chat.panelAgent === agent) chat.setPanelAgent(null);
    void useDesk.getState().openRoom(null);
    useUi.getState().setAgentTab(agent, "chat");
    chat.openDm(agent);
  }
  useUi.getState().setDmThread(agent, parent);
};
