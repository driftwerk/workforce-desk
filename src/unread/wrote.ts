import { emit } from "@tauri-apps/api/event";
import { inApp, listen, subscribe } from "../platform";

// The sessions you wrote to lately, by key: typed, pasted or dropped into
// its terminal, a message or an answer in Desk, or a prompt in a terminal of
// your own. You're working in them, so nothing pops up about one. A grid's
// own window tells the main one, which alone pops things up.

/** How long after you last wrote to a session nothing pops up about it. */
export const WROTE_MS = 5 * 60_000;

/** How often, at most, the other windows are told of one session. */
const TELL_EVERY_MS = 5_000;

const WROTE = "desk-wrote";

const last = new Map<string, number>();
const told = new Map<string, number>();
const listeners = new Set<() => void>();

const note = (session: string, now: number): void => {
  const lately = wroteLately(session, now);
  last.set(session, now);
  if (!lately) listeners.forEach((f) => f());
};

/** You wrote to session `session` (by key), just now. */
export function wroteTo(session: string, now = Date.now()): void {
  note(session, now);
  if (!inApp || now - (told.get(session) ?? -Infinity) < TELL_EVERY_MS) return;
  told.set(session, now);
  void Promise.resolve()
    .then(() => emit(WROTE, { session }))
    .catch(() => undefined);
}

/** Whether you wrote to session `session` in the last `WROTE_MS`. */
export const wroteLately = (session: string, now = Date.now()): boolean => now - (last.get(session) ?? -Infinity) < WROTE_MS;

/** Calls `f` each time you begin writing to a session you hadn't lately. */
export const onWrote = (f: () => void): (() => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

/** Hears what you write in Desk's other windows, until the answer is called. */
export const shareWriting = (): (() => void) =>
  inApp ? subscribe(listen<{ session: string }>(WROTE, (e) => note(e.payload.session, Date.now())).catch(() => () => {})) : () => {};

/** For a test: forget what you wrote. */
export const resetWrote = (): void => {
  last.clear();
  told.clear();
};
