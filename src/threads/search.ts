import { useChat } from "../chat/store";
import { agentKey, type Agent } from "../chat/types";
import { finder, hubPlan, joinPlans, type FindAsk, type FindPlan, type FoundOwner } from "./found";

export * from "./found";

// Searching an agent's threads (DW-1231): its hub, with
// `desk.threads_search`, searches its threads and the messages they hang on,
// an older hub its DM's own messages; the results, grouped by thread, best
// match first.

const owned = (roster: readonly Agent[], hub: string): Map<string, FoundOwner> => new Map(roster.filter((a) => a.hubId === hub).map((a) => [a.id, { agent: a.id, name: a.name, main: a.isDefault }]));

/** Where `ask` is read: agent `only`'s hub, for its threads alone, as its
 *  features let it. */
const planOf = (ask: FindAsk, only: string): FindPlan => {
  const { hubs, roster, hubFeatures, rosterErrors } = useChat.getState();
  const agents = roster.filter((a) => agentKey(a) === only);
  return joinPlans(hubs.filter((h) => agents.some((a) => a.hubId === h.id)).map((hub) => hubPlan(hub, hubFeatures[hub.id], owned(agents, hub.id), rosterErrors[hub.id] !== undefined, ask)));
};

const threadFinder = finder();

export const useThreadFind = threadFinder.use;
export const { setText: setFindText, setFilters: setFindFilters, clear: clearFind, more: findMore } = threadFinder;

/** Searches agent `only`'s threads afresh for `ask`. */
export const runFind = (ask: FindAsk, only: string): void => threadFinder.run(ask.q, planOf(ask, only), only);

/** The agent a found DM group opens, as the roster has it. */
export const agentOf = (hub: string, agent: string): string => agentKey({ hubId: hub, id: agent });
