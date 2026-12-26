import { phonesUntold } from "../platform";
import { samePlace } from "./address";
import type { PendingStore } from "./pairing";

/** What a workspace may still have after Desk couldn't tell it otherwise. */
export interface Untold {
  label: string;
  url: string;
  /** The phones that may still be signed in there through this computer. */
  phones: string[];
  /** Whether it is only those: this computer is as it should be there. */
  phonesOnly?: boolean;
}

const KEY = "hubs.untold";

export const readUntold = (store: PendingStore): Untold[] => {
  const kept = store.get(KEY);
  if (!Array.isArray(kept)) return [];
  return kept
    .filter((u: Partial<Untold> | null) => typeof u?.label === "string" && typeof u.url === "string")
    .map((u: Untold) => ({ ...u, phones: Array.isArray(u.phones) ? u.phones.filter((p) => typeof p === "string") : [] }));
};

const isSame = (a: Untold, b: Untold): boolean => samePlace(a.url, b.url) && !a.phonesOnly === !b.phonesOnly;

/** Forgets `read`, now that the person has read it: what is left. */
export const dropUntold = (store: PendingStore, read: Untold): Untold[] => {
  const left = readUntold(store).filter((u) => !isSame(u, read));
  store.set(KEY, left);
  return left;
};

/** Keeps `next` until the person has read it, with what is kept of the same
 *  place already: all there is. */
export const keepUntold = (store: PendingStore, next: Untold): Untold[] => {
  const kept = readUntold(store);
  const phones = new Set([...(kept.find((u) => isSame(u, next))?.phones ?? []), ...next.phones]);
  const all = [...kept.filter((u) => !isSame(u, next)), { ...next, phones: [...phones] }];
  store.set(KEY, all);
  return all;
};

/** Keeps the removed phones that a workspace couldn't be told of, which Desk
 *  says once: all there is to read. */
export const gatherUntold = async (store: PendingStore): Promise<Untold[]> => {
  try {
    for (const gone of await phonesUntold()) keepUntold(store, { ...gone, phonesOnly: true });
  } catch (e) {
    console.warn("the phones a workspace may still have couldn't be read:", e);
  }
  return readUntold(store);
};

const host = (url: string): string => url.replace(/^https?:\/\//, "");

/** What the person is told of it; `again`, Desk is connected there anew. */
export const untoldWords = ({ label, url, phones, phonesOnly }: Untold, again: boolean): string => {
  const named = new Intl.ListFormat("en-GB").format(phones);
  if (phonesOnly) return `${named} may still be signed in to ${label}, which couldn’t be told. An admin can remove ${phones.length > 1 ? "them" : "it"} there: Pairing, then Devices.`;
  const computer = again ? `${label} may still list this computer’s earlier connection` : `${label} may still list this computer`;
  const listed = phones.length ? `${computer}, and ${named} may still be signed in there.` : `${computer}.`;
  const why = again ? "" : ` It’s disconnected here, but ${host(url)} couldn’t be told.`;
  return `${listed}${why} An admin can remove ${phones.length ? "them" : "it"} there: Pairing, then Devices.`;
};
