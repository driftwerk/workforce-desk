import { conversationOf, keyOf } from "./keys";
import { readFile } from "./native";
import type { Carried } from "./outbox";

// The pictures of conversations that were shown lately, as `data:` addresses,
// while the app is open: none is written down.

/** The most of a picture that is fetched without being asked for. */
const UNASKED_BYTES = 4 * 1024 * 1024;

/** The most pixels a picture may have for the page to draw it, which takes four
 *  bytes for each, however small its file is. */
const DRAWN_PIXELS = 25_000_000;

const DRAWN = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Whether the page draws `file` itself. */
export const isPicture = ({ media_type }: Carried): boolean => DRAWN.has(media_type.split(";")[0]!.trim().toLowerCase());

/** Whether it is small enough to be drawn unasked, as far as its place says. */
export const isLight = ({ size, width, height }: Carried): boolean => size <= UNASKED_BYTES && !!width && !!height && width * height <= DRAWN_PIXELS;

/** How many characters of them are kept. */
const KEPT = 24 * 1024 * 1024;

const kept = new Map<string, string>();

/** What a file is kept under: the same in an agent's chat and in its threads. */
const nameOf = (key: string, { artifact_id }: Carried): string => {
  const { place, agent } = conversationOf(key);
  return `${keyOf(place, agent)}/${artifact_id}`;
};

/** What is shown of `file`, if it's at hand. */
export const atHand = (key: string, file: Carried): string | null => kept.get(nameOf(key, file)) ?? null;

/** Keeps `picture` at hand as what is shown of `file`. */
export const seen = (key: string, file: Carried, picture: string): void => {
  const name = nameOf(key, file);
  kept.delete(name);
  kept.set(name, picture);
  let size = [...kept.values()].reduce((sum, p) => sum + p.length, 0);
  for (const [old, p] of kept) {
    if (size <= KEPT || old === name) return;
    kept.delete(old);
    size -= p.length;
  }
};

const asAddress = (bytes: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("a picture couldn’t be read"));
    reader.readAsDataURL(bytes);
  });

const fetched = async (key: string, file: Carried): Promise<string> => {
  const { place, agent } = conversationOf(key);
  const res = await readFile(place, agent, file.artifact_id, Math.max(file.size, UNASKED_BYTES));
  if (!res.ok) throw new Error(`the picture wasn’t given: ${res.status}`);
  const picture = await asAddress(new Blob([await res.arrayBuffer()], { type: file.media_type }));
  seen(key, file, picture);
  return picture;
};

let last: Promise<unknown> = Promise.resolve();

/** The picture `file` of a conversation, after those asked for before: they
 *  come one at a time, so that words aren't held up. */
export const picture = (key: string, file: Carried): Promise<string> => {
  const next = last.then(() => atHand(key, file) ?? fetched(key, file));
  last = next.catch(() => undefined);
  return next;
};
