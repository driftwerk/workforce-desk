import { useChat } from "../chat/store";
import { splitKey } from "../chat/thread";
import { agentKey, type ChatMessage } from "../chat/types";
import { useDesk } from "../hub/store";
import { useUi } from "../shell/ui";
import { loadedSummary, type ThreadRef } from "../threads/list";
import { hasThreads, selectThread, stageWanted } from "../threads/store";

/** Thread `parent` of DM `key` as the Threads view has it, where that view
 *  shows it: in Desk's main window, for an agent's own DM on a hub with DM
 *  threads, its boss's old work channels among them. */
const inView = (key: string, parent: string): ThreadRef | null => {
  const chat = useChat.getState();
  if (useDesk.getState().detached) return null;
  const { boss, parent: within } = splitKey(key);
  if (boss || within !== undefined) return null;
  const agent = chat.roster.find((a) => agentKey(a) === key);
  return agent && hasThreads(chat, agent) ? { kind: "dm", hub: agent.hubId, agent: agent.id, parent } : null;
};

/** Message `id` of DM `key`, where it is loaded. */
const messageOf = (key: string, id: string): ChatMessage | undefined => {
  const s = useChat.getState();
  return s.histories[key]?.messages.find((m) => m.id === id) ?? s.conversations[key]?.messages.find((m) => m.id === id) ?? s.starting[key]?.find((m) => m.id === id);
};

/** Shows agent `agent`'s chat in main, where its threads open, unless it
 *  shows there already. */
export const showChat = (agent: string): void => {
  const chat = useChat.getState();
  const desk = useDesk.getState();
  const ui = useUi.getState();
  if (desk.view === "rooms" && !desk.inbox && !desk.activeRoom && chat.activeAgent === agent && (ui.agentTabs[agent] ?? "chat") === "chat") return;
  if (chat.panelAgent === agent) chat.setPanelAgent(null);
  void desk.openRoom(null);
  ui.setAgentTab(agent, "chat");
  chat.openDm(agent);
};

/** Shows agent `agent`'s chat at message `id`, which flashes: in place where
 *  the chat has read it, else with the stretch of the chat around it. */
export const openMessage = (agent: string, id: string): void => {
  stageWanted();
  showChat(agent);
  const chat = useChat.getState();
  const flash = () => useUi.getState().setFlash(id);
  if (!chat.around[agent] && messageOf(agent, id)) return flash();
  void chat.showAround(agent, id).then(flash, useDesk.getState().fail);
};

/** Opens thread `parent` of agent `agent`'s DM on the stage's far right
 *  over its chat, by `named` or what its message is about; where the
 *  Threads view doesn't show it, beside the DM in Rooms: from a grid's pane
 *  or the side panel (`inPane`), which have no room for it, the DM opens
 *  there first. */
export const openDmThread = (agent: string, parent: string, inPane = false, named?: string): void => {
  const ref = inView(agent, parent);
  if (ref) {
    showChat(agent);
    return selectThread(ref, null, named ?? loadedSummary(null, messageOf(agent, parent), undefined)?.short ?? null);
  }
  if (inPane) showChat(agent);
  useUi.getState().setDmThread(agent, parent);
};
