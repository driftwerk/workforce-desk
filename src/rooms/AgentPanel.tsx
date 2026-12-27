import { useState } from "react";
import { SubjectHistory } from "../board/History";
import { useChat } from "../chat/store";
import { agentKey, describeAgent, type Agent } from "../chat/types";
import { PutInGrid } from "../grids/PutInGrid";
import { ShownIn } from "../grids/ShownIn";
import { useGrids } from "../grids/store";
import { placesOf } from "../grids/where";
import { reveal } from "../grids/windows";
import { useDesk } from "../hub/store";
import { useUi } from "../shell/ui";
import { SidePanel } from "../panels/Stage";
import { AgentMark } from "../ui/Mark";
import { stageWanted } from "../threads/store";
import { DirectMessage } from "./Rooms";

/** Shows your DM with agent `key` in Rooms, or the conversation `key` is. */
export const openInRooms = (key: string): void => {
  void useDesk.getState().openRoom(null);
  useChat.getState().openDm(key);
};

/** Opens agent `key`'s Settings, in Rooms. */
export const openAgentSettings = (key: string): void => {
  const chat = useChat.getState();
  if (chat.panelAgent === key) chat.setPanelAgent(null);
  useUi.getState().setAgentTab(key, "settings");
  openInRooms(key);
};

/** Opens your DM with agent `key` beside the dashboard, on the dashboard
 *  view, even when a grid shows it; in Rooms anywhere else. */
export const openAgentBeside = (key: string): void => {
  stageWanted();
  if (useDesk.getState().view === "dashboard") useChat.getState().setPanelAgent(key);
  else openInRooms(key);
};

/** Opens your DM with agent `key`: where it shows in a grid, if it does;
 *  else as `openAgentBeside`. */
export const openAgent = (key: string): void => {
  if (reveal({ kind: "agent", agent: key })) return;
  openAgentBeside(key);
};

/** The agent whose DM shows beside the dashboard: only on the dashboard
 *  view, and once the roster has it. */
export function useAgentPanel(): Agent | undefined {
  const dashboard = useDesk((s) => s.view === "dashboard");
  return useChat((s) => (dashboard && s.panelAgent ? s.roster.find((a) => agentKey(a) === s.panelAgent) : undefined));
}

/** A DM beside the dashboard: the conversation, which says where a grid shows
 *  it, else can go to one, and can open in full in Rooms. */
export function AgentPanel({ agent }: { agent: Agent }) {
  const key = agentKey(agent);
  const hub = useChat((s) => s.hubs.find((h) => h.id === agent.hubId));
  const sessions = useDesk((s) => s.sessions);
  const order = useGrids((s) => s.order);
  const grids = useGrids((s) => s.grids);
  const places = placesOf({ order, grids }, sessions, `agent:${key}`);
  const close = () => useChat.getState().setPanelAgent(null);
  const [history, setHistory] = useState(false);
  return (
    <SidePanel
      className="dm-panel"
      label={agent.name}
      noun="this conversation"
      onClose={close}
      title={
        <>
          <AgentMark agent={key} name={agent.name} />
          <span className="session-title">
            <b className="display">{agent.name}</b>
            <span className="faint small">{describeAgent(agent, hub?.label ?? agent.hubId)}</span>
          </span>
        </>
      }
      actions={
        <>
          <button type="button" className="link" onClick={() => openAgentSettings(key)}>
            Settings
          </button>
          {hub?.local && (
            <button type="button" className="link" aria-expanded={history} onClick={() => setHistory((h) => !h)}>
              {history ? "Hide history" : "History"}
            </button>
          )}
          <button
            type="button"
            className="link"
            onClick={() => {
              close();
              openInRooms(key);
            }}
          >
            Open full
          </button>
          {!places.length && <PutInGrid content={{ kind: "agent", agent: key }} label={`Put ${agent.name} in a grid`} onShown={close} />}
        </>
      }
    >
      {places.length > 0 && <ShownIn places={places} loose={null} onShown={close} />}
      {history && hub?.local && <SubjectHistory subject={agent.id} label={`What ${agent.name} did`} />}
      <DirectMessage key={key} agent={key} />
    </SidePanel>
  );
}
