import type { BossView, Work } from "../../src/hub/types";

/** An agent as it's listed to the person. */
export interface Listed {
  id: string;
  name: string;
  /** Whether it's the person's own. */
  default: boolean;
  /** Whether its computer passes it a phone's messages. An older one
   *  doesn't say: then it does to its bosses alone. */
  takesPhoneMessages?: boolean;
}

/** What a computer or a workspace said of its agents. */
export interface Roster {
  /** Set for a workspace: its list has everyone there, and each takes a
   *  phone's messages unless it says otherwise. */
  isWorkspace?: boolean;
  floor?: { bosses?: readonly BossView[]; working?: readonly Work[] };
  agents?: readonly Listed[];
  /** The person's own agent, as an earlier version of the app kept it. */
  own?: string | null;
}

/** An agent as the phone shows it. */
export interface Agent {
  id: string;
  /** None when nobody has said. */
  name: string | null;
  /** Its standing as a boss, if it is one. */
  boss: BossView | null;
  /** Whether it `takes` a phone's messages, or its conversation is
   *  `readOnly` here; `gone` from its computer; or `unknown` until that has
   *  said. */
  reach: "takes" | "readOnly" | "gone" | "unknown";
  /** Set while it works on an answer in its conversation with the person:
   *  what it does `now`, in plain words, when its computer says. */
  doing: { now: string | null } | null;
}

/** What the hub writes when it has nothing to tell. */
const NOTHING_SAID = /^\s*(?:(?:now )?working on(?::| it now)|\(couldn[’']t )/i;

/** The first sentence of what a computer says an agent does. */
const briefly = (now: string): string | null => {
  if (NOTHING_SAID.test(now)) return null;
  const [line = ""] = now.trim().split("\n", 1);
  return (/^.*?[.!?](?=\s|$)/.exec(line)?.[0] ?? line).replace(/\.$/, "") || null;
};

const doingOf = ({ floor }: Roster, id: string): Agent["doing"] => {
  const turn = floor?.working?.find((w) => w.place.kind === "dm" && !w.place.thread && w.who.kind !== "session" && w.who.id === id && !w.background);
  if (!turn) return null;
  const { gist, since } = turn;
  return { now: gist && Date.parse(gist.at) >= Date.parse(since) ? briefly(gist.now) : null };
};

const reachOf = ({ isWorkspace, floor, agents }: Roster, id: string, boss: BossView | null): Agent["reach"] => {
  const listed = agents?.find((a) => a.id === id);
  if (isWorkspace) return !agents ? "unknown" : !listed ? "gone" : listed.takesPhoneMessages === false ? "readOnly" : "takes";
  const takes = listed?.takesPhoneMessages ?? (boss ? true : undefined);
  if (takes !== undefined) return takes ? "takes" : "readOnly";
  if (!floor || !agents) return "unknown";
  return listed ? "readOnly" : "gone";
};

/** Agent `id`, last known here by the name `was`. */
export const agentOn = (roster: Roster = {}, id: string, was: string | null = null): Agent => {
  const boss = roster.floor?.bosses?.find((b) => b.agent === id) ?? null;
  const name = boss?.name || roster.agents?.find((a) => a.id === id)?.name || was;
  return { id, name, boss, reach: reachOf(roster, id, boss), doing: doingOf(roster, id) };
};

/** Every agent there, and those `also` known here, each once. */
export const agentsOn = (roster: Roster = {}, also: Iterable<string> = []): string[] => [
  ...new Set([...(roster.floor?.bosses ?? []).map((b) => b.agent), ...(roster.agents ?? []).map((a) => a.id), ...also]),
];

export const isMain = (boss: BossView | null): boolean => boss?.scope.kind === "ungrouped";

/** Who the person talks to until they choose: the boss over everything in no
 *  group with a boss of its own, else their own agent where it takes a phone's
 *  messages. */
export const firstOf = (roster: Roster = {}): string | null => {
  const { isWorkspace, floor, agents, own } = roster;
  if (isWorkspace) return agents?.find((a) => a.default)?.id ?? null;
  if (!floor) return null;
  const main = floor.bosses?.find(isMain);
  const theirs = agents ? agents.find((a) => a.default)?.id : own;
  return main?.agent ?? (theirs && agentOn(roster, theirs).reach === "takes" ? theirs : null);
};
