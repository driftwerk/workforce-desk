import { agentItem, sessionItem, type ItemKey } from "../groups/model";
import type { Engine, Session, Who } from "../hub/types";
import { ENGINES, sessionOf } from "../engines/engines";
import { keyOf, type MachineId } from "../hub/machines";
import { heldFor, waitsOnYou } from "./background";

/** An agent or session on a hub, and whether that hub is this computer's. */
export interface OnHub {
  hubId: string;
  local: boolean;
  /** A machine's engine's (see hub/machines.ts). */
  machine?: MachineId;
  who: Pick<Who, "kind" | "id">;
}

/** The key (see `keyOf`) of the session of Desk's an item is about: one of
 *  this computer's, or of a machine's; null for an agent, or a session on
 *  another hub. */
export const sessionKeyOfItem = ({ local, machine, who }: Pick<OnHub, "local" | "machine" | "who">): string | null =>
  who.kind !== "session" ? null : local ? who.id : machine ? keyOf(machine, who.id) : null;

/** The sidebar item a hub's agent or session is: `session:<id>` for one of
 *  this computer's sessions, `session:<machine>/<id>` for a machine's,
 *  `session:hub:<hub>/<id>` for a workspace's (which has no row),
 *  `agent:<hub>/<agent>` for an agent. */
export const itemKeyOf = ({ hubId, local, machine, who }: OnHub): ItemKey =>
  who.kind === "session" ? sessionItem(sessionKeyOfItem({ local, machine, who }) ?? workspaceSession(hubId, who.id)) : agentItem({ hubId, id: who.id });

/** A session on a workspace's hub, which Desk doesn't hold: keyed apart
 *  from a machine's sessions (`<machine>/<id>`), so a hub whose id is a
 *  machine's can't be taken for it. */
export const workspaceSession = (hubId: string, id: string): string => `hub:${hubId}/${id}`;

/** The agent whose turn ran in folder `cwd`. A hub runs an agent's turn on
 *  its Claude Code subscription in a folder of the agent's own:
 *  `…/agents/<id>/projects/_agent-turn/work/session/at-…`, or
 *  `<worktree root>/work/<id>/_agent-turn/session/at-…`. Desk takes in every
 *  Claude Code session on the computer, that one too, as a session named
 *  after the folder (`at-dm-d4774cbb6c89-2e`). */
export const turnAgentOf = (cwd: string): string | null => {
  const parts = cwd.split(/[\\/]/);
  const at = parts.lastIndexOf("_agent-turn");
  if (parts[at - 1] === "projects" && parts[at - 3] === "agents") return parts[at - 2] || null;
  if (parts[at - 2] === "work") return parts[at - 1] || null;
  return null;
};

/** What the Claude Code CLI names a hub's agent-turn session, after its
 *  folder: `at-dm-d4774cbb6c89`, `at-dm-d4774cbb6c89-2e`. */
const TURN_NAME = /^at-[a-z]+-[0-9a-f]{12}(?:-[0-9a-f]{2})?$/i;

/** Whether a session is one a hub ran an agent's turn as: by its folder,
 *  when Desk knows it, else by its name. */
export const isAgentTurn = ({ name, cwd }: { name: string; cwd?: string | null }): boolean =>
  (!!cwd && turnAgentOf(cwd) !== null) || TURN_NAME.test(name.trim());

/** A name that is no one's to read: an agent's turn's folder, a bare id. */
const UNNAMED = /^at-(?:dm|ses|wf)-|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the hub calls an agent or session, when that is a name to read. */
export const ownName = (who: Pick<Who, "name">): string | null => {
  const name = who.name.trim();
  return name && !UNNAMED.test(name) ? name : null;
};

const ENGINE_SESSION = Object.fromEntries(ENGINES.map((e) => [e, sessionOf(e)])) as Record<Engine, string>;

/** What the hub calls an agent or session, or what it is when the hub sent
 *  no name to read. */
export const readableName = (who: Who): string => {
  const own = ownName(who);
  if (own) return own;
  if (who.kind === "agent") return "Agent";
  const name = who.name.trim();
  return name.startsWith("at-") ? "Agent turn" : who.engine ? ENGINE_SESSION[who.engine] : "Session";
};

/** What an agent or session is called here: one of this computer's
 *  sessions by the name the person gave it (`names`, by id). */
export const nameOf = ({ who, local, machine }: { who: Who; local: boolean; machine?: MachineId }, names: Readonly<Record<string, string>>): string => {
  const key = sessionKeyOfItem({ local, machine, who });
  return (key ? names[key] : undefined) ?? readableName(who);
};

/** How many needs wait on each item: the one count every badge shows. */
export const countsByItem = (needs: readonly OnHub[]): Map<ItemKey, number> =>
  needs.reduce((counts, n) => {
    const key = itemKeyOf(n);
    return counts.set(key, (counts.get(key) ?? 0) + 1);
  }, new Map<ItemKey, number>());

/** Whether session `s` (by its key) needs the person: something waits on
 *  them for it, or it stopped on what only they can answer. */
export const sessionWaits = (key: string, s: Session | undefined, needs: ReadonlyMap<ItemKey, number>): boolean =>
  needs.has(sessionItem(key)) || (!!s && (waitsOnYou(s) || !!heldFor(s)));
