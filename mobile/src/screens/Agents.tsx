import { useEffect } from "react";
import { agentOn, agentsOn, isMain, type Agent } from "../agents";
import { choose, NO_MESSAGES, useChats, type Chat } from "../chat";
import { Icon } from "../icons";
import { keyOf, partsOf } from "../keys";
import { refreshAgents, STALE, useLive, type Desk, type Fresh, type Reading } from "../live";
import { push, show } from "../nav";
import { isOver, isTheirs, type Outbox } from "../outbox";
import { PlaceLine, PlaceTrouble } from "../Place";
import { isReached, isWorkspace, useNameOf, usePlaces, type Place } from "../places";
import { Pull } from "../Pull";
import { useShown } from "../shown";
import { talkWith } from "../talking";
import { Bar, Empty, IconButton, Mark } from "../ui";
import { leftWords } from "../words";

interface Row {
  key: string;
  agent: Agent;
  used: number;
  /** What the person wrote it that isn't there yet. */
  left: Outbox;
}

const order = ({ used, agent: { boss, name } }: Row): [number, number, string] => [-used, isMain(boss) ? 0 : boss ? 1 : 2, name ?? ""];

const byOrder = (a: Row, b: Row): number => {
  const [[usedA, rankA, nameA], [usedB, rankB, nameB]] = [order(a), order(b)];
  return usedA - usedB || rankA - rankB || nameA.localeCompare(nameB);
};

/** The agents of one place, the last used first: those it has, and any
 *  other the phone still holds something of. */
const rowsOf = (place: string, desk: Desk | undefined, chats: Record<string, Chat>, outbox: Outbox): Row[] => {
  const left = outbox.filter((m) => !isOver(m));
  const held = Object.keys(chats).filter((key) => partsOf(key).place === place && chats[key]!.read?.messages.length);
  return agentsOn(desk, [...outbox.map((m) => m.agent), ...held.map((key) => partsOf(key).id)])
    .map((id) => {
      const key = keyOf(place, id);
      const { name = null, used = 0 } = chats[key] ?? {};
      return { key, agent: agentOn(desk, id, name), used, left: left.filter((m) => m.agent === id) };
    })
    .sort(byOrder);
};

export function Agents() {
  const places = usePlaces();
  const { desks, fresh } = useLive();
  const { chats, outboxes } = useChats();
  const shown = useShown();
  const talking = shown?.agent ? keyOf(shown.place.id, shown.agent) : null;
  useEffect(() => void refreshAgents(), []);
  const groups = places
    .map((place) => ({ place, rows: rowsOf(place.id, desks[place.id], chats, outboxes[place.id] ?? NO_MESSAGES) }))
    .sort((a, b) => (b.rows[0]?.used ?? 0) - (a.rows[0]?.used ?? 0));
  return (
    <main className="screen">
      <Bar title="Choose an agent" />
      <Pull refresh={refreshAgents} />
      {groups.map(({ place, rows }) => (
        <section key={place.id} className="group">
          <PlaceLine place={place} />
          <PlaceTrouble place={place} />
          {rows.length > 0 && (
            <ul className="card rows">
              {rows.map((row) => (
                <AgentRow key={row.key} row={row} chosen={row.key === talking} fresh={fresh[place.id] ?? STALE} />
              ))}
            </ul>
          )}
          {rows.length === 0 ? <NoAgents place={place} desk={desks[place.id]} /> : <NotAll place={place} />}
        </section>
      ))}
    </main>
  );
}

/** How the reading of a place's agents went, since it could be reached: a
 *  computer's takes both what it says of its bosses and its list. */
const useRead = (place: Place): Reading =>
  useLive(({ fresh }) => {
    const { floor, agents } = fresh[place.id] ?? STALE;
    if (isWorkspace(place)) return agents;
    return floor === "failed" || agents === "failed" ? "failed" : floor === "read" && agents === "read" ? "read" : "unread";
  });

/** Why there is no agent to show of `place`. */
export function NoAgents({ place, desk }: { place: Place; desk: Desk | undefined }) {
  const read = useRead(place);
  const name = useNameOf(place);
  if (isWorkspace(place) && desk?.agents) return <Empty title="No agents yet">There’s nobody in {name} for you to talk to. Its admin can change that.</Empty>;
  if (desk?.floor && desk.agents) return <Empty title="No agents yet">Set one up in Desk on {name}, and talk to it from here.</Empty>;
  if (!isReached(place)) return <Empty title={`This phone hasn’t read ${name}’s agents yet`} />;
  if (read === "failed") return <Empty title="Your agents couldn’t be read">Desk keeps trying.</Empty>;
  return <Empty title="Getting your agents…" />;
}

/** That there may be more agents of `place` than are listed. */
function NotAll({ place }: { place: Place }) {
  const read = useRead(place);
  if (!isReached(place) || read === "read") return null;
  return (
    <p className="muted" role="status">
      {read === "failed" ? "Some agents couldn’t be read. Desk keeps trying." : "Getting the rest…"}
    </p>
  );
}

const standing = ({ boss, reach, doing }: Agent, { floor }: Fresh): string | null => {
  if (reach === "gone") return "No longer there";
  if (reach === "readOnly") return "Can’t take messages from a phone";
  if (floor === "read" && (doing || boss?.state === "working")) return "Working";
  return boss && (isMain(boss) ? "Your main boss" : "A group’s boss");
};

function AgentRow({ row: { key, agent, left }, chosen, fresh }: { row: Row; chosen: boolean; fresh: Fresh }) {
  const name = agent.name ?? "An agent";
  const line = standing(agent, fresh);
  return (
    <li className="with-talk">
      <button
        type="button"
        className={agent.reach === "gone" ? "row past" : "row"}
        aria-current={chosen ? "true" : undefined}
        onClick={() => {
          choose(key);
          show("chat");
        }}
      >
        <Mark name={name} />
        <span className="row-words">
          <b>{name}</b>
          {line && <span className="state">{line}</span>}
          {left.length > 0 && (
            <span className="state" data-state={left.some(isTheirs) ? "blocked" : undefined}>
              {leftWords(left)}
            </span>
          )}
        </span>
        {chosen && <Icon name="check" size={18} />}
      </button>
      {agent.reach !== "gone" && agent.reach !== "readOnly" && <IconButton icon="settings" label={`How ${name} sounds`} onPress={() => push({ page: "sounds", at: key })} />}
      {agent.reach !== "gone" && agent.reach !== "readOnly" && <IconButton icon="voice" label={`Talk with ${name}`} onPress={() => talkWith(key)} />}
    </li>
  );
}
