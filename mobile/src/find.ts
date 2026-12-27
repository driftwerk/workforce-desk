import { FEATURES } from "../../src/chat/types";
import { finder, hubPlan, joinPlans, type FindAsk, type FindPlan, type FoundOwner } from "../../src/threads/found";
import { agentOn, firstOf } from "./agents";
import { useLive } from "./live";
import { hubOf, isReached, placesNow, type Place } from "./places";
import { agentsAt } from "./threads";

// Searching every thread from the phone: each place as it can, its threads
// at once, else each DM's own messages, and one out of reach named as not
// answering.

const phoneFinder = finder();

export const useFind = phoneFinder.use;
export const { setText: setFindText, setFilters: setFindFilters, clear: clearFind, more: findMore } = phoneFinder;

const ownersAt = (place: Place): Map<string, FoundOwner> => {
  const desk = useLive.getState().desks[place.id];
  return new Map(agentsAt(desk).map((id) => [id, { agent: id, name: agentOn(desk, id).name ?? id, main: firstOf(desk) === id }]));
};

/** Where `ask` is read: every place, by what it said it can do. */
const planOf = (ask: FindAsk): FindPlan => {
  const { fresh } = useLive.getState();
  return joinPlans(
    placesNow().map((place) => {
      const reached = isReached(place);
      const features = reached ? (fresh[place.id]?.features ?? undefined) : undefined;
      return hubPlan(hubOf(place), features, ownersAt(place), !reached || fresh[place.id]?.agents === "failed", ask);
    }),
  );
};

/** Searches every place for `ask` afresh. */
export const runFind = (ask: FindAsk): void => phoneFinder.run(ask.q, planOf(ask));

/** The places' features, as one string that changes only when one does. */
export const featuresSignature = (fresh: ReturnType<typeof useLive.getState>["fresh"]): string =>
  Object.entries(fresh)
    .map(([id, f]) => `${id}:${f.agents}:${f.features ? "said" : "unsaid"}:${[...(f.features ?? [])].filter((x) => x === FEATURES.threadsSearch || x === FEATURES.search).join(",")}`)
    .sort()
    .join(" ");
