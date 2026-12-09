// Sessions that were ended: the hub lists only what's open, so an ended
// one leaves the sidebar's groups and a pane loses what it shows. These
// find it again on its engine, to resume or remove it.

import { create } from "zustand";
import { HubError } from "../hub/client";
import { splitKey } from "../hub/machines";
import { hubOf, useDesk } from "../hub/store";
import type { Session } from "../hub/types";

/** How many of the most recently ended sessions the sidebar lists. */
export const ENDED_SHOWN = 8;

/** Where the sessions you ended yourself are remembered. */
export const ENDED_KEY = "desk.sidebar.endedByYou";
const KEPT = 100;

const readMarks = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(ENDED_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
};

/** The sessions you ended yourself, newest first: the hub doesn't say who
 *  closed one, and only these (not those a boss closed as finished, or
 *  that closed in their own terminals) are kept in the sidebar to resume. */
export const useEndedByYou = create<{ keys: string[] }>(() => ({ keys: readMarks() }));

const keep = (keys: string[]): void => {
  useEndedByYou.setState({ keys });
  try {
    localStorage.setItem(ENDED_KEY, JSON.stringify(keys));
  } catch {
    // Not kept (storage off or full): remembered until Desk restarts.
  }
};

/** Notes that you ended session `key`. */
export const markEnded = (key: string): void => keep([key, ...useEndedByYou.getState().keys.filter((k) => k !== key)].slice(0, KEPT));

/** Forgets `key`: resumed, or removed. */
export const unmarkEnded = (key: string): void => {
  const { keys } = useEndedByYou.getState();
  if (keys.includes(key)) keep(keys.filter((k) => k !== key));
};

/** Reads what was remembered again (for tests). */
export const reloadEnded = (): void => useEndedByYou.setState({ keys: readMarks() });

/** Resumes the ended session `key` (see `keyOf`) and opens it, unless
 *  it shows where it was asked from already (its pane); what went wrong,
 *  said plainly, as a rejection. */
export async function resumeEnded(
  key: string,
  { open = true }: { open?: boolean } = {},
): Promise<void> {
  const on = splitKey(key);
  const hub = hubOf(on.machine);
  if (!hub)
    throw new Error(
      "Desk isn’t connected to the machine this session ran on, so it can’t resume it from here.",
    );
  try {
    await hub.resume(on.id);
  } catch (e) {
    if (e instanceof HubError && e.status === 404)
      throw new Error(
        "It was removed from Desk, so there's nothing to resume.",
      );
    throw e;
  }
  unmarkEnded(key);
  if (open) useDesk.getState().open(key);
}

/** The ended session `key` as its engine lists it, or null when it's no
 *  longer there (removed, or past what the engine lists). */
export async function findEnded(key: string): Promise<Session | null> {
  const on = splitKey(key);
  const hub = hubOf(on.machine);
  if (!hub) return null;
  return (await hub.closedSessions()).find((s) => s.id === on.id) ?? null;
}
