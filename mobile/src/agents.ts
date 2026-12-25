import type { BossView } from "../../src/hub/types";

/** An agent as its computer lists it to the person. */
export interface Listed {
  id: string;
  name: string;
  /** Whether it's the person's own. */
  default: boolean;
}

/** What a computer said of its agents. */
export interface Roster {
  floor?: { bosses?: readonly BossView[] };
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
  /** Whether it `takes` a phone's messages: a computer passes them to its
   *  bosses alone, so any other is `readOnly`; `gone` from there; or
   *  `unknown` until its computer has said. */
  reach: "takes" | "readOnly" | "gone" | "unknown";
}

const reachOf = ({ floor, agents }: Roster, id: string, boss: BossView | null): Agent["reach"] => {
  if (boss) return "takes";
  if (!floor || !agents) return "unknown";
  return agents.some((a) => a.id === id) ? "readOnly" : "gone";
};

/** Agent `id`, last known here by the name `was`. */
export const agentOn = (roster: Roster = {}, id: string, was: string | null = null): Agent => {
  const boss = roster.floor?.bosses?.find((b) => b.agent === id) ?? null;
  const name = boss?.name || roster.agents?.find((a) => a.id === id)?.name || was;
  return { id, name, boss, reach: reachOf(roster, id, boss) };
};

/** Every agent there, and those `also` known here, each once. */
export const agentsOn = (roster: Roster = {}, also: Iterable<string> = []): string[] => [
  ...new Set([...(roster.floor?.bosses ?? []).map((b) => b.agent), ...(roster.agents ?? []).map((a) => a.id), ...also]),
];

export const isMain = (boss: BossView | null): boolean => boss?.scope.kind === "ungrouped";

/** Who the person talks to until they choose: the boss over everything in no
 *  group with a boss of its own, else their own agent where it is a boss. */
export const firstOf = ({ floor, agents, own }: Roster = {}): string | null => {
  const theirs = agents ? agents.find((a) => a.default)?.id : own;
  const bosses = floor?.bosses ?? [];
  return (bosses.find(isMain) ?? bosses.find((b) => b.agent === theirs))?.agent ?? null;
};
