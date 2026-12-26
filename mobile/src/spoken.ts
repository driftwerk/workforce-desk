import { create } from "zustand";
import { keyOf } from "./keys";
import type { TalkView } from "./native";

interface Spoken {
  /** The spoken conversation there is, or the last there was; null before
   *  any. */
  view: TalkView | null;
  /** The conversation whose messages aren't the page's: they are handed to the
   *  spoken one, until it has given them back. */
  taken: string | null;
}

export const useSpoken = create<Spoken>(() => ({ view: null, taken: null }));

export const isTaken = (key: string): boolean => useSpoken.getState().taken === key;

export const takes = (key: string): void => useSpoken.setState({ taken: key });

export const letsGo = (): void => useSpoken.setState({ taken: null });

/** The conversation that goes on aloud, from the moment it's asked for until
 *  it is over. */
export const runningIn = ({ view, taken }: Spoken): string | null => {
  if (!view) return taken;
  return view.phase === "ended" ? null : keyOf(view.place, view.agent);
};
