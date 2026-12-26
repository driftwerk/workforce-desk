import { create } from "zustand";
import { partsOf, without } from "./keys";
import { dropFiles, pickFiles, showAttached, type Attached, type AttachFrom, type Unfit } from "./native";
import { isWorkspace, type Place } from "./places";

// What the person attached and hasn't sent, by the key of where they write:
// a conversation with an agent, or whatever else is written to at a place.

/** The most files a message takes, and the most bytes of each. */
export const MAX_FILES = 10;
export const MAX_BYTES = 25 * 1024 * 1024;

export interface Attaching {
  files: readonly Attached[];
  /** Whether more are being chosen, or made ready. */
  isChoosing: boolean;
  /** Why something wasn't attached. */
  problem: string | null;
  needsCamera: boolean;
}

export const NOTHING: Attaching = { files: [], isChoosing: false, problem: null, needsCamera: false };

export const useAttaching = create<Record<string, Attaching>>(() => ({}));

export const attachedTo = (key: string): readonly Attached[] => (useAttaching.getState()[key] ?? NOTHING).files;

const patch = (key: string, change: Partial<Attaching>): void => useAttaching.setState((all) => ({ [key]: { ...(all[key] ?? NOTHING), ...change } }));

/** Why nothing can be attached at `place`, in words to show; null when it
 *  can. */
export const cannotAttach = (place: Place): string | null =>
  isWorkspace(place) ? null : "Desk on your computer needs an update before it can take pictures and files from this phone.";

const WHY: Record<Unfit["why"], string> = {
  tooBig: "is over 25 MB",
  empty: "is empty",
  unreadable: "can’t be read",
  tooManyPixels: "is too large a picture",
  tooMany: `is one too many: ${MAX_FILES} go at a time`,
};

const unfit = (refused: readonly Unfit[]): string | null => (refused.length === 0 ? null : `${refused.map(({ name, why }) => `${name} ${WHY[why]}`).join(". ")}.`);

const drop = (place: string, files: readonly Attached[]): void => {
  if (files.length > 0) void dropFiles(place, files.map((f) => f.id)).catch((e: unknown) => console.warn("a file wasn’t deleted yet:", e));
};

/** Has the person choose what goes with what they write at `key`. */
export const attach = async (key: string, from: AttachFrom): Promise<void> => {
  const { place } = partsOf(key);
  const most = MAX_FILES - attachedTo(key).length;
  if (most <= 0) return patch(key, { problem: `That’s ${MAX_FILES} already, which is all that go at a time.` });
  patch(key, { isChoosing: true, problem: null, needsCamera: false });
  const isWanted = (): boolean => key in useAttaching.getState();
  try {
    const came = await pickFiles(place, from, most, MAX_BYTES);
    if (!isWanted()) return drop(place, came.type === "attached" ? came.files : []);
    if (came.type === "noCamera") return patch(key, { needsCamera: true });
    const isNothing = from === "paste" && came.files.length + came.refused.length === 0;
    patch(key, { files: [...attachedTo(key), ...came.files], problem: isNothing ? "There was nothing to paste." : unfit(came.refused) });
  } catch (e) {
    console.warn("nothing could be attached:", e);
    if (isWanted()) patch(key, { problem: "That couldn’t be attached. Try again." });
  } finally {
    if (isWanted()) patch(key, { isChoosing: false });
  }
};

/** Says why what the person attached doesn't go as it is. */
export const sayOfAttached = (key: string, problem: string): void => patch(key, { problem });

export const detach = (key: string, file: Attached): void => {
  patch(key, { files: attachedTo(key).filter((f) => f !== file), problem: null });
  drop(partsOf(key).place, [file]);
};

export const lookAt = (key: string, file: Attached): Promise<void> =>
  showAttached(partsOf(key).place, file).catch((e: unknown) => {
    console.warn("what was attached couldn’t be shown:", e);
    patch(key, { problem: `${file.name} couldn’t be opened.` });
  });

const forget = (isOne: (key: string) => boolean): void => useAttaching.setState((all) => without(all, isOne), true);

/** What was attached at `key`, which is whoever asks's to send and to drop. */
export const takeAttached = (key: string): readonly Attached[] => {
  const files = attachedTo(key);
  forget((k) => k === key);
  return files;
};

export const forgetAttached = (key: string): void => drop(partsOf(key).place, takeAttached(key));

/** The place is let go of, and all the native side had of it is gone. */
export const forgetAttachedAt = (place: string): void => forget((key) => partsOf(key).place === place);
