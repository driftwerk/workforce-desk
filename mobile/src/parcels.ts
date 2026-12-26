import { create } from "zustand";
import { keyOf, without } from "./keys";
import { dropFiles, keepOnlyFiles, readSaved, uploadFile, type Attached, type Upload } from "./native";
import { isOld, leftIn, type Carried, type Outbox } from "./outbox";
import { isReached, placeOf } from "./places";
import { save } from "./saved";

// The messages whose files are still on their way to a place. They are apart
// from its outbox, which may be a spoken conversation's meanwhile, and so that
// a big file holds up nothing: once its files are there, one goes to the
// outbox, as any message, and is known by the same id.

export interface Packed extends Attached {
  /** Once its place has it. */
  carried?: Carried;
}

export interface Parcel {
  id: string;
  agent: string;
  text: string;
  /** When the person sent it, or had it sent again. */
  at: string;
  files: readonly Packed[];
  /** Why it was given back to the person. */
  why?: string;
  /** Whether it may have been handed over before the app was closed. */
  isHandedOver?: boolean;
}

export const NO_PARCELS: readonly Parcel[] = [];

/** By place; none for one whose parcels haven't been restored. */
export const useParcels = create<Record<string, readonly Parcel[]>>(() => ({}));

/** How many messages of `box` and `parcels` would be lost with them. */
export const leftWith = (box: Outbox, parcels: readonly Parcel[]): { unsent: number; unsure: number } => {
  const { unsent, unsure } = leftIn(box);
  return { unsent: unsent + parcels.length, unsure };
};

/** Whether one was given back in a conversation that isn't `shown`. */
export const isGivenBackElsewhere = (all: Record<string, readonly Parcel[]>, shown: (key: string) => boolean): boolean =>
  Object.entries(all).some(([place, parcels]) => parcels.some((p) => p.why && !shown(keyOf(place, p.agent))));

const RETRY_MS = 5_000;
const WAITED = "It waited for more than a day.";
const GONE = "This phone no longer has the file. Attach it again.";
const TOO_OLD = "This workspace is too old to take pictures and files.";
const NOT_THERE = "It isn’t there any more, or can’t take files from a phone.";
const NO_REASON = "The file wasn’t taken.";

const parcelsAt = (place: string): readonly Parcel[] => useParcels.getState()[place] ?? NO_PARCELS;
const isAt = (place: string, id: string): boolean => parcelsAt(place).some((p) => p.id === id);

const change = async (place: string, to: (all: readonly Parcel[]) => readonly Parcel[]): Promise<void> => {
  const was = useParcels.getState()[place];
  const all = was && to(was);
  if (!all || all === was) return;
  useParcels.setState({ [place]: all });
  await save(place, "parcels", all);
};

const unkept = (e: unknown): void => console.warn("how files stand wasn’t kept:", e);

const patch = (place: string, id: string, to: (was: Parcel) => Partial<Parcel>): Promise<void> =>
  change(place, (all) => (all.some((p) => p.id === id) ? all.map((p) => (p.id === id ? { ...p, ...to(p) } : p)) : all)).catch(unkept);

/** Lets go of `gone`, with what this phone has of their files. */
const letGo = async (place: string, gone: (p: Parcel) => boolean): Promise<void> => {
  const files = parcelsAt(place).filter(gone).flatMap((p) => p.files.map((f) => f.id));
  await change(place, (all) => (all.some(gone) ? all.filter((p) => !gone(p)) : all)).catch(unkept);
  if (files.length > 0) await dropFiles(place, files).catch((e: unknown) => console.warn("files that aren’t needed any more weren’t deleted yet:", e));
};

/** Gives a place's outbox, or its spoken conversation, a message whose files
 *  are there. */
export type HandsOver = (place: string, parcel: Parcel, files: readonly Carried[]) => Promise<void>;

const retries = new Map<string, ReturnType<typeof setTimeout>>();
const going = new Set<string>();

/** What a message is to say of `file`. */
const carriedAs = ({ artifact_id, media_type, filename, size, width, height }: Carried): Carried => ({ artifact_id, media_type, filename, size, ...(width && height && { width, height }) });

const whyNot = (came: Exclude<Upload, { type: "done" }>): string => {
  if (came.type === "refused") return came.status === 404 ? NOT_THERE : came.words || NO_REASON;
  return came.type === "tooOld" ? TOO_OLD : GONE;
};

/** Gives `file` to its place; whether what is next can go on now. */
const carry = async (place: string, { id, agent }: Parcel, file: Packed): Promise<boolean> => {
  const came = await uploadFile(place, agent, file).catch((e: unknown) => {
    console.warn("a file isn’t known to have arrived:", e);
    return { type: "later" } as const;
  });
  if (came.type === "later") return false;
  if (came.type === "done") {
    const carried = carriedAs(came.file);
    await patch(place, id, ({ files }) => ({ files: files.map((f) => (f.id === file.id ? { ...f, carried } : f)) }));
    return true;
  }
  const why = whyNot(came);
  await patch(place, id, () => ({ why }));
  return true;
};

const goAll = async (place: string, handsOver: HandsOver): Promise<void> => {
  for (;;) {
    await giveBackOldParcels(place);
    const at = placeOf(place);
    const parcel = parcelsAt(place).find((p) => !p.why);
    if (!at || !isReached(at) || !parcel) return;
    const file = parcel.files.find((f) => !f.carried);
    if (file) {
      if (await carry(place, parcel, file)) continue;
      if (useParcels.getState()[place]) retries.set(place, setTimeout(() => void sendParcels(place, handsOver), RETRY_MS));
      return;
    }
    await patch(place, parcel.id, () => ({ isHandedOver: true }));
    // The person may have let it go meanwhile.
    if (!isAt(place, parcel.id)) continue;
    await handsOver(place, parcel, parcel.files.flatMap((f) => f.carried ?? []));
    await letGo(place, (p) => p.id === parcel.id);
  }
};

/** Has the files of a place's messages go there, one at a time, while it can be
 *  reached, and each message once its own are there. */
export const sendParcels = async (place: string, handsOver: HandsOver): Promise<void> => {
  clearTimeout(retries.get(place));
  retries.delete(place);
  if (going.has(place)) return;
  going.add(place);
  await goAll(place, handsOver).finally(() => going.delete(place));
};

/** Rejects when it couldn't be kept: then it is lost with the app. */
export const pack = (place: string, parcel: Parcel): Promise<void> => change(place, (all) => [...all, parcel]);

/** Lets go of a message, whose files are on none. */
export const unpack = (place: string, id: string): Promise<void> => letGo(place, (p) => p.id === id);

export const packAgain = (place: string, id: string): Promise<void> => patch(place, id, () => ({ why: undefined, at: new Date().toISOString() }));

export const giveBackOldParcels = (place: string): Promise<void> => {
  const now = Date.now();
  const isDue = (p: Parcel): boolean => !p.why && isOld(p, now);
  return change(place, (all) => (all.some(isDue) ? all.map((p) => (isDue(p) ? { ...p, why: WAITED } : p)) : all)).catch(unkept);
};

/** Shows what was kept of a place, but for what its outbox has (`isThere`), and
 *  deletes the files that nothing is left of. */
export const restoreParcels = async (place: string, isThere: (id: string) => boolean): Promise<void> => {
  let all: readonly Parcel[] | null = null;
  try {
    all = JSON.parse((await readSaved(place, "parcels")) ?? "[]") as Parcel[];
  } catch (e) {
    console.warn("the messages with files couldn’t be read:", e);
  }
  if (!placeOf(place)) return;
  const left = (all ?? NO_PARCELS).filter((p) => !isThere(p.id));
  useParcels.setState({ [place]: left });
  if (!all) return;
  if (left.length < all.length) await save(place, "parcels", left).catch(unkept);
  const files = left.flatMap((p) => p.files.map((f) => f.id));
  await keepOnlyFiles(place, files).catch((e: unknown) => console.warn("old files weren’t deleted yet:", e));
};

export const forgetParcelsOf = (place: string, agent: string): Promise<void> => letGo(place, (p) => p.agent === agent);

export const forgetParcels = (place: string): void => {
  clearTimeout(retries.get(place));
  retries.delete(place);
  useParcels.setState((all) => without(all, (id) => id === place), true);
};
