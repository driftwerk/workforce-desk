import { create } from "zustand";
import { partsOf } from "./keys";
import type { LicencesOf } from "./licences";

export type Tab = "needs" | "sessions" | "chat" | "threads";

/** A screen over the tabs. */
export type Page =
  | { page: "session"; computer: string; id: string }
  | { page: "need"; computer: string; key: string }
  /** A thread of the person's DM with `agent`, on message `parent`; opened
   *  at match `at` of a search for `q`. */
  | { page: "thread"; computer: string; agent: string; parent: string; find?: { q: string; at: string } }
  | { page: "talk"; at: string }
  | { page: "agents" }
  | { page: "settings" }
  | { page: "voice" }
  | { page: "sounds"; at: string }
  | { page: "defaultVoice"; computer: string }
  /** `for` an agent, the default, or nobody yet. */
  | { page: "addVoice"; computer: string; for: string | null }
  | { page: "licences" }
  | { page: "licence"; of: LicencesOf }
  | { page: "pair" }
  | { page: "workspace" };

interface Nav {
  /** None until the person chose one. */
  tab: Tab | null;
  /** The screens over the tab, the one shown last. */
  over: Page[];
}

export const useNav = create<Nav>(() => ({ tab: null, over: [] }));

export const show = (tab: Tab): void => useNav.setState({ tab, over: [] });
export const push = (page: Page): void => useNav.setState(({ over }) => ({ over: [...over, page] }));
/** Takes the person to what they say aloud with the agent at `at`, over
 *  whatever screen they are on. */
export const showTalk = (at: string): void =>
  useNav.setState(({ over }) => {
    const top = over.at(-1);
    return top?.page === "talk" && top.at === at ? {} : { over: [...over.filter((p) => p.page !== "talk"), { page: "talk", at }] };
  });
export const back = (): void => useNav.setState(({ over }) => ({ over: over.slice(0, -1) }));
/** Takes the person to a session, in place of what it asked. */
export const showSession = (computer: string, id: string): void =>
  useNav.setState(({ over }) => {
    const under = over.at(-1)?.page === "need" ? over.slice(0, -1) : over;
    const top = under.at(-1);
    return { over: top?.page === "session" && top.computer === computer && top.id === id ? under : [...under, { page: "session", computer, id }] };
  });
/** Closes the need `key` once it's answered, unless the person has gone on
 *  to another screen. */
export const leaveNeed = (computer: string, key: string): void => {
  const top = useNav.getState().over.at(-1);
  if (top?.page === "need" && top.computer === computer && top.key === key) back();
};

export const leaveComputer = (computer: string): void =>
  useNav.setState(({ over }) => ({ over: over.filter((p) => !("computer" in p && p.computer === computer) && !(p.page === "sounds" && partsOf(p.at).place === computer)) }));
