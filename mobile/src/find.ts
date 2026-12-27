import { FEATURES } from "../../src/chat/types";
import { useMemo } from "react";
import { finder, hubPlan, joinPlans, type FindAsk, type FindPlan, type FoundOwner } from "../../src/threads/found";
import { agentOn, firstOf } from "./agents";
import { useLive } from "./live";
import { hubOf, isReached, nameAmong, placesNow, usePlaces, type Place } from "./places";
import { agentsAt, featuresIn } from "./threads";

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
      const features = reached ? (featuresIn(fresh[place.id]) ?? undefined) : undefined;
      return hubPlan(hubOf(place), features, ownersAt(place), !reached || fresh[place.id]?.agents === "failed", ask);
    }),
  );
};

const searches = (features: ReadonlySet<string>): boolean => features.has(FEATURES.threadsSearch) || features.has(FEATURES.search);

/** The reached places, by name, too old to be searched at all. */
export const useUnsearchable = (): string[] => {
  const places = usePlaces();
  const fresh = useLive((s) => s.fresh);
  return useMemo(
    () =>
      places.filter((p) => {
        const features = isReached(p) ? featuresIn(fresh[p.id]) : null;
        return !!features && !searches(features);
      }).map((p) => nameAmong(p, places)),
    [places, fresh],
  );
};

/** Searches every place for `ask` afresh. */
export const runFind = (ask: FindAsk): void => phoneFinder.run(ask.q, planOf(ask));

/** The places' features, as one string that changes only when one does. */
export const featuresSignature = (fresh: ReturnType<typeof useLive.getState>["fresh"]): string =>
  Object.entries(fresh)
    .map(([id, f]) => `${id}:${f.agents}:${f.features ? "said" : f.silent ? "silent" : "unsaid"}:${[...(f.features ?? [])].filter((x) => x === FEATURES.threadsSearch || x === FEATURES.search).join(",")}`)
    .sort()
    .join(" ");
