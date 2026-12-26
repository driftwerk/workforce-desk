import { create } from "zustand";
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
