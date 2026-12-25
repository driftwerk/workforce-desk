import { firstOf } from "./agents";
import { latestOf, useChats } from "./chat";
import { paired, useComputers } from "./computers";
import { partsOf } from "./keys";
import { useLive } from "./live";
import type { Computer } from "./native";

/** Who Chat is with: the agent the person chose last, on whichever computer;
 *  until they choose, the first computer's first. No agent when that has
 *  none. */
export const useShown = (): { computer: Computer; agent: string | null } | null => {
  const computers = paired(useComputers((s) => s.list));
  const latest = useChats((s) => latestOf(s.chats));
  const chosen = latest ? partsOf(latest) : null;
  const theirs = computers.find((c) => c.id === chosen?.place);
  const computer = theirs ?? computers[0];
  const first = useLive((s) => (computer ? firstOf(s.desks[computer.id]) : null));
  return computer ? { computer, agent: theirs && chosen ? chosen.id : first } : null;
};
