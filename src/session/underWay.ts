// What the person set going in a session and waits on the hub for: allowing
// a refused tool, trying a held model anyway, a restart, a handoff. Each can
// take most of a minute and is offered in more than one place, so it is kept
// by session, not by button: one at a time, wherever it was pressed.

import { create } from "zustand";
import { turnedDown } from "../hub/client";
import { useDesk } from "../hub/store";
import type { Session } from "../hub/types";
import { hubSaid, hubsOwnWords } from "../ui/hubSaid";

export type Doing = "allow" | "try" | "restart" | "handoff";

/** Why the hub, or the way to it, didn't do it. */
export interface Refusal {
  said: string;
  /** In the hub's own words. */
  own: boolean;
  /** The hub didn't go ahead, and named no other reason. */
  turnedDown: boolean;
}

interface UnderWay {
  /** What is under way, by session key (a handoff's by `handoffKey`). */
  doing: Record<string, Doing>;
  /** Why the last click to allow was refused, by session key. */
  allow: Record<string, Refusal>;
  /** Why the last try, or restart, was refused, by session key. */
  hold: Record<string, Refusal>;
}

export const useUnderWay = create<UnderWay>(() => ({ doing: {}, allow: {}, hold: {} }));

/** A handoff of a session, apart from what goes on in the session itself. */
export const handoffKey = (sessionKey: string): string => `handoff:${sessionKey}`;

const without = <T>(r: Record<string, T>, key: string): Record<string, T> => {
  if (!(key in r)) return r;
  const { [key]: _, ...rest } = r;
  return rest;
};

/** Runs `call` unless something is under way for `key` already (false:
 *  nothing was sent). A failure is kept beside its button, and thrown. */
export const one = async (key: string, what: Doing, call: () => Promise<unknown>): Promise<boolean> => {
  if (useUnderWay.getState().doing[key]) return false;
  useUnderWay.setState((s) => ({
    doing: { ...s.doing, [key]: what },
    ...(what === "allow" ? { allow: without(s.allow, key) } : { hold: without(s.hold, key) }),
  }));
  try {
    await call();
    return true;
  } catch (e) {
    const refusal: Refusal = { said: hubSaid(e), own: hubsOwnWords(e), turnedDown: turnedDown(e) };
    if (what === "allow") useUnderWay.setState((s) => ({ allow: { ...s.allow, [key]: refusal } }));
    else if (what !== "handoff") useUnderWay.setState((s) => ({ hold: { ...s.hold, [key]: refusal } }));
    throw e;
  } finally {
    useUnderWay.setState((s) => ({ doing: without(s.doing, key) }));
  }
};

/** Forgets why a try or a restart was refused, once the person read it. */
export const holdRead = (key: string): void => {
  if (!useUnderWay.getState().doing[key]) useUnderWay.setState((s) => ({ hold: without(s.hold, key) }));
};

const askedFor = (s: Session | undefined): string => (s?.asked?.denied ? `${s.asked.denied.tool} ${s.asked.denied.detail}` : "");

// Once a session's hold is over, so is what was said of it; and a refusal
// to allow one thing says nothing of the next.
useDesk.subscribe((s, was) => {
  if (s.sessions === was.sessions) return;
  const { allow, hold } = useUnderWay.getState();
  for (const key of new Set([...Object.keys(allow), ...Object.keys(hold)])) {
    const [now, then] = [s.sessions[key], was.sessions[key]];
    if (then?.modelHeld && !now?.modelHeld) useUnderWay.setState((u) => ({ allow: without(u.allow, key), hold: without(u.hold, key) }));
    else if (askedFor(now) !== askedFor(then)) useUnderWay.setState((u) => ({ allow: without(u.allow, key) }));
  }
});
