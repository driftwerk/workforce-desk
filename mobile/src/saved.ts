import { readSaved, writeSaved, type SavedName } from "./native";

const LATER_MS = 1_000;

const waiting = new Map<string, ReturnType<typeof setTimeout>>();

const keyOf = (computer: string, name: SavedName): string => `${name}/${computer}`;

/** What was kept of `computer`, or null when nothing readable was. */
export const restore = async <T>(computer: string, name: SavedName): Promise<T | null> => {
  try {
    const kept = await readSaved(computer, name);
    return kept === null ? null : (JSON.parse(kept) as T);
  } catch (e) {
    console.warn("what was kept of a computer couldn’t be read:", e);
    return null;
  }
};

export const save = (computer: string, name: SavedName, value: unknown): Promise<void> =>
  writeSaved(computer, name, JSON.stringify(value));

/** Keeps what `value` gives a moment from now, once for many changes. */
export const saveSoon = (computer: string, name: SavedName, value: () => unknown): void => {
  const key = keyOf(computer, name);
  if (waiting.has(key)) return;
  waiting.set(
    key,
    setTimeout(() => {
      waiting.delete(key);
      save(computer, name, value()).catch((e: unknown) => console.warn("a computer’s data wasn’t kept:", e));
    }, LATER_MS),
  );
};

/** Keeps nothing more of `computer`. */
export const forgetSaves = (computer: string): void =>
  [...waiting].forEach(([key, timer]) => {
    if (!key.endsWith(`/${computer}`)) return;
    clearTimeout(timer);
    waiting.delete(key);
  });
