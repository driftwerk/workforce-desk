import { firstOf } from "./agents";
import { latestOf, useChats } from "./chat";
import { partsOf } from "./keys";
import { useLive } from "./live";
import { usePlaces, type Place } from "./places";

/** Who Chat is with: the agent the person chose last, wherever it
 *  is; until they choose, the first place's first. No agent when that has
 *  none. */
export const useShown = (): { place: Place; agent: string | null } | null => {
  const places = usePlaces();
  const latest = useChats((s) => latestOf(s.chats));
  const chosen = latest ? partsOf(latest) : null;
  const theirs = places.find((p) => p.id === chosen?.place);
  const place = theirs ?? places[0];
  const first = useLive((s) => (place ? firstOf(s.desks[place.id]) : null));
  return place ? { place, agent: theirs && chosen ? chosen.id : first } : null;
};
