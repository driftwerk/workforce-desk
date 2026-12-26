import { create } from "zustand";
import { connectThrough, followThrough, leaveThrough, type Passage } from "./native";
import { push } from "./nav";

/** How a computer letting this phone in to its workspaces goes; null while it
 *  isn't. */
export const useThrough = create<Passage | null>(() => null);

const goes = (passage: Passage | null): void => useThrough.setState(passage, true);

export const listenToThrough = (): Promise<void> => followThrough(goes);

/** Has `computer` let this phone in to its workspaces `which`; to all of them
 *  for null. */
export const through = (computer: string, which: string[] | null, phone: string): void => {
  goes({ computer, way: { type: "reading" }, waitSecs: null, workspaces: [] });
  connectThrough(computer, which, phone).catch((e: unknown) => {
    console.warn("a computer couldn’t be asked:", e);
    goes({ computer, way: { type: "ended", why: "failed" }, waitSecs: null, workspaces: [] });
  });
};

export const leave = (): void => {
  goes(null);
  leaveThrough().catch((e: unknown) => console.warn("how it went wasn’t put away:", e));
};

/** Opens the screen to choose a computer's workspaces on, or what still goes
 *  on. */
export const openThrough = (): void => {
  const way = useThrough.getState()?.way.type;
  if (way === "over" || way === "ended") leave();
  push({ page: "through" });
};
