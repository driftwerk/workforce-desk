import { shownState } from "../floor/background";
import { keyOf, LOCAL, machineOf, splitKey, type MachineId } from "./machines";
import type { DeskEvent, Session } from "./types";

// What every engine's events make of the sessions the page keeps, by key:
// pure, so any page that hears an engine's events can keep them.

/** Whether key `k` is one of `machine`'s sessions. */
export const onMachine = (k: string, machine: MachineId): boolean => splitKey(k).machine === machine;

/** Every session but `machine`'s. */
export const othersThan = (sessions: Record<string, Session>, machine: MachineId): Record<string, Session> =>
  Object.values(sessions).some((s) => machineOf(s) === machine)
    ? Object.fromEntries(Object.entries(sessions).filter(([k]) => !onMachine(k, machine)))
    : sessions;

/** Every session but this computer's, by key. */
const remoteOf = (sessions: Record<string, Session>): Record<string, Session> =>
  Object.fromEntries(Object.entries(sessions).filter(([k]) => !onMachine(k, LOCAL)));

/** `sessions` once `machine`'s engine said `e` (already stamped): its
 *  snapshot replaces its own sessions, and only those. */
export const apply = (sessions: Record<string, Session>, e: DeskEvent, machine: MachineId = LOCAL): Record<string, Session> => {
  switch (e.type) {
    case "snapshot": {
      const mine = Object.fromEntries(e.sessions.map((s) => [keyOf(machine, s.id), s]));
      // This computer's first, as before machines.
      return machine === LOCAL ? { ...mine, ...remoteOf(sessions) } : { ...othersThan(sessions, machine), ...mine };
    }
    case "session":
      return { ...sessions, [keyOf(machine, e.session.id)]: e.session };
    case "removed": {
      const { [keyOf(machine, e.id)]: _gone, ...rest } = sessions;
      return rest;
    }
    default:
      return sessions;
  }
};

const RANK: Record<Session["state"], number> = {
  blocked: 0,
  asking: 0,
  working: 1,
  starting: 1,
  done: 2,
  interrupted: 3,
  idle: 4,
  stopped: 5,
  closed: 6,
};

export const sortedSessions = (sessions: Record<string, Session>): Session[] =>
  Object.values(sessions).sort(
    (a, b) => RANK[shownState(a)] - RANK[shownState(b)] || b.updatedAt.localeCompare(a.updatedAt),
  );
