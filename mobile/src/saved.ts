import { readSaved, writeSaved, type SavedName } from "./native";

const LATER_MS = 1_000;

const waiting = new Map<string, ReturnType<typeof setTimeout>>();

const keyOf = (place: string, name: SavedName): string => `${name}/${place}`;

/** What was kept of `place`, or null when nothing was; throws when it can’t
 *  be read. */
export const readKept = async <T>(place: string, name: SavedName): Promise<T | null> => {
  const kept = await readSaved(place, name);
  return kept === null ? null : (JSON.parse(kept) as T);
};

/** What was kept of `place`, or null when nothing readable was. */
export const restore = async <T>(place: string, name: SavedName): Promise<T | null> => {
  try {
    return await readKept<T>(place, name);
  } catch (e) {
    console.warn("what was kept of a place couldn’t be read:", e);
    return null;
  }
};

export const save = (place: string, name: SavedName, value: unknown): Promise<void> =>
  writeSaved(place, name, JSON.stringify(value));

/** Keeps what `value` gives a moment from now, once for many changes. */
export const saveSoon = (place: string, name: SavedName, value: () => unknown): void => {
  const key = keyOf(place, name);
  if (waiting.has(key)) return;
  waiting.set(
    key,
    setTimeout(() => {
      waiting.delete(key);
      save(place, name, value()).catch((e: unknown) => console.warn("a place’s data wasn’t kept:", e));
    }, LATER_MS),
  );
};

export const forgetSaves = (place: string): void =>
  [...waiting].forEach(([key, timer]) => {
    if (!key.endsWith(`/${place}`)) return;
    clearTimeout(timer);
    waiting.delete(key);
  });
