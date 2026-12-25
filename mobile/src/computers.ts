import { create } from "zustand";
import type { HubAccount } from "../../src/chat/types";
import { followComputers, type Computer } from "./native";

interface Computers {
  /** None until the native side has said which there are. */
  list: Computer[] | null;
  /** Whether it said that it can't read them yet. */
  locked: boolean;
}

export const useComputers = create<Computers>(() => ({ list: null, locked: false }));

export const listenToComputers = (): Promise<void> =>
  followComputers((list) => useComputers.setState({ list, locked: list === null }));

const NONE: Computer[] = [];

export const paired = (list: Computer[] | null): Computer[] => {
  const all = list ?? NONE;
  return all.some((c) => c.link === "removed") ? all.filter((c) => c.link !== "removed") : all;
};

export const computerOf = (id: string): Computer | undefined => useComputers.getState().list?.find((c) => c.id === id);

export const useComputer = (id: string): Computer | undefined => useComputers((s) => s.list?.find((c) => c.id === id));

export const isOnline = (id: string): boolean => computerOf(id)?.link === "online";

/** Computer `c` as Desk's own modules name a hub. Its address is never
 *  dialled: the native side goes by the id. */
export const hubOf = ({ id, name }: Pick<Computer, "id" | "name">): HubAccount => ({
  id,
  label: name,
  url: "https://computer.invalid",
  local: false,
  revision: "",
});
