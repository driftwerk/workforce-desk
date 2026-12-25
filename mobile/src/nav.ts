import { create } from "zustand";

export type Tab = "needs" | "sessions" | "chat";

/** A screen over the tabs. */
export type Page =
  | { page: "session"; computer: string; id: string }
  | { page: "need"; computer: string; key: string }
  | { page: "settings" }
  | { page: "voiceTrial" }
  | { page: "pair" };

interface Nav {
  tab: Tab;
  /** The screens over the tab, the one shown last. */
  over: Page[];
  /** Whose boss Chat shows; the first computer's when it's gone. */
  chat: string | null;
}

export const useNav = create<Nav>(() => ({ tab: "sessions", over: [], chat: null }));

export const show = (tab: Tab): void => useNav.setState({ tab, over: [] });
export const push = (page: Page): void => useNav.setState(({ over }) => ({ over: [...over, page] }));
export const back = (): void => useNav.setState(({ over }) => ({ over: over.slice(0, -1) }));
/** Closes the need `key` once it's answered, unless the person has gone on
 *  to another screen. */
export const leaveNeed = (computer: string, key: string): void => {
  const top = useNav.getState().over.at(-1);
  if (top?.page === "need" && top.computer === computer && top.key === key) back();
};

export const leaveComputer = (computer: string): void =>
  useNav.setState(({ over, chat }) => ({
    over: over.filter((p) => !("computer" in p && p.computer === computer)),
    chat: chat === computer ? null : chat,
  }));

export const chatWith = (computer: string): void => useNav.setState({ tab: "chat", over: [], chat: computer });
