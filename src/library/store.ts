import { create } from "zustand";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { useDesk } from "../hub/store";
import { useUi } from "../shell/ui";
import { LIBRARY_FEATURE, libraryOf, type Acted, type Click, type Item, type ItemDetail, type ItemKind, type LibraryQuery, type Undone } from "./api";
import { UNLINKED_HUB } from "./words";

// Your Library across your hubs: read from each hub that keeps one when its
// link opens, when it says your Library changed, when the query changes and
// after you publish or delete. Each item remembers the hub it's on.

/** One item, and the hub that keeps it. */
export interface Held {
  hubId: string;
  item: Item;
}

/** The item open in the Library's details. */
export interface Picked {
  hubId: string;
  id: string;
}

interface Library {
  /** Each hub's items, in its own order. */
  items: Record<string, Item[]>;
  /** Hubs whose last read failed. */
  failed: Record<string, true>;
  query: LibraryQuery;
  /** The kind of item the Library shows. */
  kind: ItemKind;
  picked: Picked | null;
  /** The app open in the Apps view. */
  app: Picked | null;
}

const EMPTY = (): Library => ({ items: {}, failed: {}, query: { status: null, q: "" }, kind: "widget", picked: null, app: null });

export const useLibrary = create<Library>(EMPTY);

/** Your hubs that keep a Library. */
export const libraryHubs = (s: { hubs: readonly HubAccount[]; hubFeatures: Record<string, ReadonlySet<string>> }): HubAccount[] =>
  s.hubs.filter((h) => s.hubFeatures[h.id]?.has(LIBRARY_FEATURE));

/** What hub `id` is called: its label, or what a hub Desk no longer has
 *  is called. */
export const hubNamed = (hubs: readonly HubAccount[], id: string): string => hubs.find((h) => h.id === id)?.label ?? UNLINKED_HUB;

const hubOf = (hubId: string): HubAccount | undefined => useChat.getState().hubs.find((h) => h.id === hubId);

const hubFor = (hubId: string): HubAccount => {
  const hub = hubOf(hubId);
  if (!hub) throw new Error("That workspace isn’t paired any more.");
  return hub;
};

const sameAccount = (a: HubAccount | undefined, b: HubAccount): boolean => !!a && a.url === b.url && a.revision === b.revision;

const without = <V>(record: Record<string, V>, key: string): Record<string, V> => Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

/** How many reads of each hub's Library have begun: only the latest one's
 *  answer is kept. */
const begun = new Map<string, number>();

/** Reads `hub`'s Library again, as the query stands, when it keeps one. */
export async function readLibrary(hub: HubAccount): Promise<void> {
  if (!useChat.getState().hubFeatures[hub.id]?.has(LIBRARY_FEATURE)) return;
  const nth = (begun.get(hub.id) ?? 0) + 1;
  begun.set(hub.id, nth);
  const latest = () => begun.get(hub.id) === nth && sameAccount(hubOf(hub.id), hub);
  try {
    const items = await libraryOf(hub).list(useLibrary.getState().query);
    if (latest()) useLibrary.setState((s) => ({ items: { ...s.items, [hub.id]: items }, failed: without(s.failed, hub.id) }));
  } catch (e) {
    console.warn(`couldn’t read the Library on ${hub.label}:`, e);
    if (latest()) useLibrary.setState((s) => ({ failed: { ...s.failed, [hub.id]: true } }));
  }
}

/** Reads every hub's Library again. */
export const readAllLibraries = (): Promise<void> => Promise.all(libraryHubs(useChat.getState()).map(readLibrary)).then(() => undefined);

/** Narrows the list to `query`, read again from every hub. */
export function setLibraryQuery(query: Partial<LibraryQuery>): Promise<void> {
  useLibrary.setState((s) => ({ query: { ...s.query, ...query } }));
  return readAllLibraries();
}

/** Hub `hubId` is no longer followed: its items go. */
export const libraryGone = (hubId: string): void =>
  useLibrary.setState((s) => ({
    items: without(s.items, hubId),
    failed: without(s.failed, hubId),
    picked: s.picked?.hubId === hubId ? null : s.picked,
    app: s.app?.hubId === hubId ? null : s.app,
  }));

/** Every item across your hubs, each hub's order kept. */
export const allItems = (items: Record<string, Item[]>): Held[] => Object.entries(items).flatMap(([hubId, list]) => list.map((item) => ({ hubId, item })));

/** The item `picked`, as it stands. */
export const pickedItem = (s: Pick<Library, "items" | "picked">): Held | null => {
  const item = s.picked && s.items[s.picked.hubId]?.find((x) => x.id === s.picked!.id);
  return item ? { hubId: s.picked!.hubId, item } : null;
};

export const pickItem = (picked: Picked | null): void => useLibrary.setState({ picked });

/** Your apps across your hubs: each hub's published ones and your drafts,
 *  in its order. */
export const appsOf = (items: Record<string, Item[]>): Held[] => allItems(items).filter(({ item }) => item.kind === "app");

/** The app open in the Apps view, as it stands. */
export const openedApp = (s: Pick<Library, "items" | "app">): Held | null => {
  const item = s.app && s.items[s.app.hubId]?.find((x) => x.id === s.app!.id);
  return item ? { hubId: s.app!.hubId, item } : null;
};

/** Opens app `app` in the Apps view. */
export function openApp(app: Picked): void {
  useLibrary.setState({ app });
  useUi.getState().closeSettings();
  useDesk.getState().setView("apps");
}

/** Shows the Library's items of kind `kind`. */
export const showKind = (kind: ItemKind): void => useLibrary.setState({ kind });

/** Opens the Library, on kind `kind` when given. */
export function openLibrary(kind?: ItemKind): void {
  if (kind) showKind(kind);
  useUi.getState().closeSettings();
  useDesk.getState().setView("library");
}

const heldItem = (id: string, hubId: string | undefined): Held | undefined =>
  allItems(useLibrary.getState().items).find((h) => h.item.id === id && (hubId === undefined || h.hubId === hubId));

/** Opens the Library at item `id`, of hub `hubId` or else of whichever of
 *  your hubs keeps it: the whole Library is read again when it isn't among
 *  what's listed. */
export async function openLibraryItem(id: string, hubId?: string): Promise<void> {
  if (!heldItem(id, hubId)) await setLibraryQuery({ status: null, q: "" });
  const held = heldItem(id, hubId);
  if (held) pickItem({ hubId: held.hubId, id });
  openLibrary();
  if (!held) useDesk.getState().fail("That isn’t in your Library on any hub Desk is linked to.");
}

/** Your own hub, when it keeps a Library: where copies go. */
export const ownLibraryHub = (s: { hubs: readonly HubAccount[]; hubFeatures: Record<string, ReadonlySet<string>> }): HubAccount | undefined =>
  libraryHubs(s).find((h) => h.local);

/** Copies the item `detail` names, shown on hub `hubId` as `spec`, into
 *  your Library on your own hub as a draft whose feeds stay linked to
 *  `hubId`'s; what the hub said of it. */
export async function copyToLibrary(hubId: string, detail: ItemDetail, spec: unknown): Promise<string> {
  const own = ownLibraryHub(useChat.getState());
  if (!own) throw new Error("Your own hub doesn’t keep a Library yet.");
  const feeds = detail.entry.wired.flatMap((w) => (w.kind === "feed" && w.name !== null ? [{ id: w.id, name: w.name }] : []));
  try {
    const { said } = await libraryOf(own).copy({ hub: hubId, name: detail.entry.name, description: detail.entry.description, spec, feeds });
    return said;
  } finally {
    await readLibrary(own);
  }
}

/** Does `act` on hub `hubId`, then reads its Library again; the hub's
 *  refusal is thrown in its words. */
async function acting(hubId: string, act: (api: ReturnType<typeof libraryOf>) => Promise<unknown>): Promise<void> {
  const hub = hubFor(hubId);
  try {
    await act(libraryOf(hub));
  } finally {
    await readLibrary(hub);
  }
}

/** Publishes the latest version of item `id`. */
export const publishItem = (hubId: string, id: string): Promise<void> => acting(hubId, (api) => api.publish(id, false));

/** Takes item `id` back to a draft: only its owner sees it. */
export const backToDraft = (hubId: string, id: string): Promise<void> => acting(hubId, (api) => api.publish(id, true));

/** Deletes item `id`, even while dashboards show it (they then say it
 *  was removed); its details close. */
export async function removeItem(hubId: string, id: string): Promise<void> {
  await acting(hubId, (api) => api.remove(id, true));
  useLibrary.setState((s) => (s.picked?.hubId === hubId && s.picked.id === id ? { picked: null } : s));
}

/** Runs `click` on app `id` of hub `hubId`. */
export const actOn = (hubId: string, id: string, click: Click): Promise<Acted> => libraryOf(hubFor(hubId)).act(id, click);

/** Puts back what click `action` on hub `hubId` did. */
export const undoClick = (hubId: string, action: string): Promise<Undone> => libraryOf(hubFor(hubId)).undo(action);

/** For a test: forget what was read. */
export function resetLibrary(): void {
  begun.clear();
  useLibrary.setState(EMPTY());
}
