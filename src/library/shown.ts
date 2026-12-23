import { useEffect } from "react";
import { create } from "zustand";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { plainError } from "../ui/plainError";
import { libraryOf, type ItemDetail } from "./api";

// The items agents show in conversations, by the hub the conversation is
// on, the item and the version shown. Each is read from that hub, as you,
// when it comes on screen, again while it's there whenever that hub says
// your Library changed or its link comes back, and forgotten once it's off
// screen. What was read last stays while the hub can't be reached.

/** What Desk has of one item shown: what it read last, and why the last
 *  read failed: the hub couldn't be reached (`unreached`), it refused in
 *  its words (`refused`), or it says there's no such item you can see
 *  (`gone`). */
export interface ShownState {
  detail: ItemDetail | null;
  unreached: boolean;
  refused: string | null;
  gone: boolean;
}

export const useShown = create<{ items: Record<string, ShownState> }>(() => ({ items: {} }));

export const shownKey = (hubId: string, id: string, version: number | undefined): string => `${hubId}/${id}/${version ?? ""}`;

const parts = (key: string): { hubId: string; id: string; version: number | undefined } => {
  const [hubId, id, v] = key.split("/") as [string, string, string];
  return { hubId, id, version: v ? Number(v) : undefined };
};

/** How many on screen show each item. */
const mounted = new Map<string, number>();

const hubOf = (hubId: string): HubAccount | undefined => useChat.getState().hubs.find((h) => h.id === hubId);

const kept = (key: string, change: (had: ShownState) => ShownState): void =>
  useShown.setState((s) => ({ items: { ...s.items, [key]: change(s.items[key] ?? { detail: null, unreached: false, refused: null, gone: false }) } }));

/** Reads the item `key` names from its hub; an answer for one since off
 *  screen, or from a hub since unpaired or paired again, is dropped. */
async function read(key: string): Promise<void> {
  const { hubId, id, version } = parts(key);
  const hub = hubOf(hubId);
  if (!hub) return;
  const same = () => {
    const now = hubOf(hubId);
    return mounted.has(key) && now?.url === hub.url && now.revision === hub.revision;
  };
  try {
    const detail = await libraryOf(hub).get(id, version);
    if (same()) kept(key, () => ({ detail, unreached: false, refused: null, gone: false }));
  } catch (e) {
    if (!same()) return;
    const answered = e instanceof HubError;
    const gone = answered && e.status === 404;
    kept(key, (had) => ({ detail: gone ? null : had.detail, unreached: !answered, refused: answered && !gone ? plainError(e) : null, gone }));
  }
}

/** Reads every item on screen from hub `hubId` again. */
export const readShownOn = (hubId: string): Promise<void> =>
  Promise.all(
    [...mounted.keys()]
      .filter((key) => parts(key).hubId === hubId)
      .map(read),
  ).then(() => undefined);

/** Hub `hubId` is no longer followed: what Desk had of its items goes. */
export const shownGone = (hubId: string): void =>
  useShown.setState((s) => ({ items: Object.fromEntries(Object.entries(s.items).filter(([key]) => parts(key).hubId !== hubId)) }));

/** Item `id` of hub `hubId` at `version`, as shown: read as it comes on
 *  screen, unless it's on screen already, and forgotten as the last one
 *  showing it goes. */
export function useShownItem(hubId: string, id: string, version: number | undefined): ShownState | undefined {
  const key = shownKey(hubId, id, version);
  useEffect(() => {
    const n = mounted.get(key) ?? 0;
    mounted.set(key, n + 1);
    if (n === 0) void read(key);
    return () => {
      const left = (mounted.get(key) ?? 1) - 1;
      if (left > 0) return void mounted.set(key, left);
      mounted.delete(key);
      useShown.setState((s) => ({ items: Object.fromEntries(Object.entries(s.items).filter(([k]) => k !== key)) }));
    };
  }, [key]);
  return useShown((s) => s.items[key]);
}

/** For a test: forget every item shown. */
export const resetShown = (): void => {
  mounted.clear();
  useShown.setState({ items: {} });
};
