import { useEffect } from "react";
import { create } from "zustand";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import type { LibraryContent } from "../grids/engine";
import { HubError } from "../hub/client";
import { libraryOf, type Item } from "../library/api";
import { useLibrary } from "../library/store";
import { plainError } from "../ui/plainError";

// What dashboards show: each placed item of a Library, read from its own
// hub (its published spec, or the version it's pinned to), and read again
// whenever that hub's Library is.

/** A placed item as read: its entry and the spec it's shown with; gone
 *  from its Library; or why it couldn't be read. */
export type Shown = { state: "ready"; entry: Item; spec: unknown } | { state: "missing" } | { state: "failed"; said: string };

export const useShown = create<{ byKey: Record<string, Shown> }>(() => ({ byKey: {} }));

/** What `c` is kept under. */
export const shownKey = (c: Pick<LibraryContent, "hub" | "item" | "follow">): string => `${c.hub}/${c.item}@${c.follow}`;

const set = (key: string, shown: Shown): void => useShown.setState((s) => ({ byKey: { ...s.byKey, [key]: shown } }));

/** Reads `c` from `hub`. A read that fails but for the item being gone
 *  keeps what was read before, if anything. */
export async function readShown(hub: HubAccount, c: LibraryContent): Promise<void> {
  const key = shownKey(c);
  const api = libraryOf(hub);
  try {
    const detail = await api.get(c.item);
    const spec = c.follow === "published" ? detail.spec : (await api.version(c.item, Number(c.follow))).spec;
    set(key, { state: "ready", entry: detail.entry, spec });
  } catch (e) {
    if (e instanceof HubError && e.status === 404 && useShown.getState().byKey[key]?.state !== "failed") set(key, { state: "missing" });
    else if (useShown.getState().byKey[key]?.state !== "ready") set(key, { state: "failed", said: plainError(e) });
  }
}

/** What `c` shows, read while it's on screen, and the account of the hub
 *  it's on (none when Desk isn't linked to it any more). */
export function useShownItem(c: LibraryContent | null): { shown: Shown | undefined; hub: HubAccount | undefined } {
  const hub = useChat((s) => (c ? s.hubs.find((h) => h.id === c.hub) : undefined));
  const read = useLibrary((s) => (c ? s.items[c.hub] : undefined));
  const key = c && shownKey(c);
  const shown = useShown((s) => (key ? s.byKey[key] : undefined));
  useEffect(() => {
    if (c && hub) void readShown(hub, c);
  }, [key, hub, read]);
  return { shown, hub };
}

/** For a test: forget what was read. */
export const resetShown = (): void => useShown.setState({ byKey: {} });
