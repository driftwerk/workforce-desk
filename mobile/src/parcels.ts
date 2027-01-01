import { create } from "zustand";
import { keyOf, without } from "./keys";
import { dropFiles, keepOnlyFiles, readSaved, takeBackFiles, uploadFile, type Attached, type Upload } from "./native";
import { takesFiles } from "./live";
import { isOld, leftIn, type Carried, type Outbox } from "./outbox";
import { isReached, isWorkspace, placeOf } from "./places";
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

/** The last thing the person wrote of `parcels` and `box`. */
export const lastWritten = (parcels: readonly Parcel[], box: Outbox): string | undefined => {
  const [parcel, message] = [parcels.at(-1), box.at(-1)];
  return (parcel && message && Date.parse(message.at) > Date.parse(parcel.at) ? message : (parcel ?? message))?.id;
};

/** Whether one was given back in a conversation that isn't `shown`. */
export const isGivenBackElsewhere = (all: Record<string, readonly Parcel[]>, shown: (key: string) => boolean): boolean =>
  Object.entries(all).some(([place, parcels]) => parcels.some((p) => p.why && !shown(keyOf(place, p.agent))));

/** How soon files that didn't arrive go again, at first and at the longest. */
const RETRY_MS = 5_000;
const LONGEST_MS = 600_000;
/** How many times a place may answer that it can't take a file just now. */
const MOST_FAILED = 5;
const WAITED = "It waited for more than a day.";
const GONE = "This phone no longer has the file. Attach it again.";
const TOO_OLD = "This workspace is too old to take pictures and files.";
/** The same of a computer, which may also have nowhere to keep them. */
export const TAKES_NONE = "Desk on your computer can’t take pictures and files from this phone yet. If there’s an update for it, that may help.";
const NOT_THERE = "It isn’t there any more, or can’t take files from a phone.";
const NO_REASON = "The file wasn’t taken.";
const CANT_NOW = "It can’t take files just now.";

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

/** How the files of a message that didn't arrive are tried. */
interface Tries {
  failed: number;
  /** How many of those its place answered. */
  answered: number;
  /** Until when they rest. */
  until: number;
}

const tries = new Map<string, Tries>();

/** Has what never got to a place that can't be reached now go as soon as it
 *  can be. */
export const goSoon = (place: string): void => parcelsAt(place).forEach(({ id }) => tries.get(id)?.answered === 0 && tries.delete(id));

/** Deletes what this phone has of `files`, but for those of `held` and of the
 *  messages here. */
export const dropBut = async (place: string, files: readonly string[], held: ReadonlySet<string>): Promise<void> => {
  const still = new Set(parcelsAt(place).flatMap((p) => p.files.map((f) => f.id)));
  const gone = files.filter((id) => !still.has(id) && !held.has(id));
  if (gone.length > 0) await dropFiles(place, gone).catch((e: unknown) => console.warn("files that aren’t needed any more weren’t deleted yet:", e));
};

/** Lets go of `gone`, with what this phone has of their files but for `held`. */
const letGo = async (place: string, gone: (p: Parcel) => boolean, held: () => ReadonlySet<string> = () => new Set()): Promise<void> => {
  const going = parcelsAt(place).filter(gone);
  going.forEach((p) => tries.delete(p.id));
  await change(place, (all) => (all.some(gone) ? all.filter((p) => !gone(p)) : all)).catch(unkept);
  await dropBut(place, going.flatMap((p) => p.files.map((f) => f.id)), held());
};

/** Where a message goes once its files are at its place: its outbox, or its
 *  spoken conversation. */
export interface Outlet {
  takes: (place: string, parcel: Parcel, files: readonly Carried[]) => Promise<void>;
  /** The files of what is there, which this phone keeps until its place has
   *  the message. */
  holds: (place: string) => ReadonlySet<string>;
}

/** What places said they have since the app was opened. */
const there = new Set<string>();

/** Whether `place` has what `message` carries, as far as can be told: a
 *  computer lets go of what no message took in a while, and knows nothing of
 *  what was given before the phone was paired again. */
export const isKnownThere = (place: string, { files = [] }: { files?: readonly Carried[] }): boolean => files.every(({ id }) => !id || there.has(`${place}/${id}`));

const isAtComputer = (place: string): boolean => {
  const at = placeOf(place);
  return !!at && !isWorkspace(at);
};

/** `parcel` as one whose files `place` is to be asked for once more. */
const askedAnew = (place: string, parcel: Parcel): Parcel => (isAtComputer(place) ? { ...parcel, files: parcel.files.map(({ carried: _, ...file }) => file) } : parcel);

const retries = new Map<string, ReturnType<typeof setTimeout>>();
const going = new Set<string>();

/** What a message is to say of `file`. */
const carriedAs = (id: string, { artifact_id, media_type, filename, size, width, height }: Carried): Carried => ({ id, artifact_id, media_type, filename, size, ...(width && height && { width, height }) });

const whyNot = (place: string, came: Exclude<Upload, { type: "done" }>): string => {
  if (came.type === "refused") return came.status === 404 ? NOT_THERE : came.words || NO_REASON;
  if (came.type === "gone") return GONE;
  return isAtComputer(place) ? TAKES_NONE : TOO_OLD;
};

/** Gives `file` of a message to its place, or says why that won't have it, or
 *  has the message rest a while. */
const carry = async (place: string, { id, agent, files }: Parcel, file: Packed): Promise<void> => {
  const came = await uploadFile(place, agent, file).catch((e: unknown) => {
    console.warn("a file isn’t known to have arrived:", e);
    return { type: "later", answered: false, moved: false, words: null } as const;
  });
  // What was on its way as the person let it go may have come after that.
  if (!isAt(place, id)) return takeBackFrom(place, agent, [file]);
  if (came.type === "done") {
    tries.delete(id);
    there.add(`${place}/${file.id}`);
    const carried = carriedAs(file.id, came.file);
    return patch(place, id, (p) => ({ files: p.files.map((f) => (f.id === file.id ? { ...f, carried } : f)) }));
  }
  const was = (came.type === "later" && came.moved ? null : tries.get(id)) ?? { failed: 0, answered: 0 };
  const answered = was.answered + Number(came.type === "later" && came.answered);
  if (came.type === "later" && answered < MOST_FAILED) {
    tries.set(id, { failed: was.failed + 1, answered, until: Date.now() + Math.min(LONGEST_MS, RETRY_MS * 2 ** was.failed) });
    return;
  }
  tries.delete(id);
  const why = came.type === "later" ? (came.words ?? CANT_NOW) : whyNot(place, came);
  return patch(place, id, () => ({ why: files.length > 1 ? `${file.name}: ${why}` : why }));
};

const goAll = async (place: string, outlet: Outlet): Promise<void> => {
  for (;;) {
    await giveBackOldParcels(place);
    const at = placeOf(place);
    if (!at || !isReached(at)) return;
    const takes = takesFiles(place);
    // It hasn't said: once it has, they go.
    if (takes === null) return;
    if (!takes) return change(place, (all) => (all.some((p) => !p.why) ? all.map((p) => (p.why ? p : { ...p, why: TAKES_NONE })) : all)).catch(unkept);
    const left = parcelsAt(place).filter((p) => !p.why);
    const restsFor = ({ id }: Parcel): number => (tries.get(id)?.until ?? 0) - Date.now();
    const parcel = left.find((p) => restsFor(p) <= 0);
    if (!parcel) {
      if (left.length > 0) retries.set(place, setTimeout(() => void sendParcels(place, outlet), Math.min(...left.map(restsFor))));
      return;
    }
    const file = parcel.files.find((f) => !f.carried);
    if (file) {
      await carry(place, parcel, file);
      continue;
    }
    await patch(place, parcel.id, () => ({ isHandedOver: true }));
    // The person may have let it go meanwhile.
    if (!isAt(place, parcel.id)) continue;
    await outlet.takes(place, parcel, parcel.files.flatMap((f) => f.carried ?? []));
    await letGo(place, (p) => p.id === parcel.id, () => outlet.holds(place));
  }
};

/** Has the files of a place's messages go there, one at a time, while it can be
 *  reached, and each message once its own are there: one whose files don't
 *  arrive holds up no other. */
export const sendParcels = async (place: string, outlet: Outlet): Promise<void> => {
  clearTimeout(retries.get(place));
  retries.delete(place);
  if (going.has(place)) return;
  going.add(place);
  await goAll(place, outlet).finally(() => going.delete(place));
};

/** Whether a place's messages with files were restored, and so can be added
 *  to. */
export const canPack = (place: string): boolean => place in useParcels.getState();

/** Rejects when it couldn't be kept: then it is lost with the app, or at once
 *  where nothing can be packed yet. */
export const pack = async (place: string, ...parcels: readonly Parcel[]): Promise<void> => {
  if (!canPack(place)) throw new Error("its messages with files aren’t restored yet");
  await change(place, (all) => [...all, ...parcels]);
};

/** Has a place let go of files it was given for `agent`, on a message that
 *  doesn't go after all: it does by itself in a while. */
export const takeBackFrom = (place: string, agent: string, files: readonly { id?: string }[] = []): void => {
  const ids = files.flatMap((f) => f.id ?? []);
  if (ids.length > 0) void takeBackFiles(place, agent, ids).catch((e: unknown) => console.warn("files that aren’t sent weren’t taken back yet:", e));
};

const takeBack = (place: string, isOne: (p: Parcel) => boolean): Promise<void> => {
  parcelsAt(place).filter(isOne).forEach((p) => takeBackFrom(place, p.agent, p.files));
  return letGo(place, isOne);
};

/** Lets go of a message, whose files are on none. */
export const unpack = (place: string, id: string): Promise<void> => takeBack(place, (p) => p.id === id);

/** Lets go of the messages that `isThere` after all, sent before: their place
 *  has their files with them. */
export const letGoOfArrived = (place: string, isThere: (id: string) => boolean): Promise<void> => letGo(place, (p) => isThere(p.id));

export const packAgain = (place: string, id: string): Promise<void> => {
  tries.delete(id);
  return patch(place, id, (p) => ({ ...askedAnew(place, p), why: undefined, at: new Date().toISOString() }));
};

export const giveBackOldParcels = (place: string): Promise<void> => {
  const now = Date.now();
  const isDue = (p: Parcel): boolean => !p.why && isOld(p, now);
  return change(place, (all) => (all.some(isDue) ? all.map((p) => (isDue(p) ? { ...p, why: WAITED } : p)) : all)).catch(unkept);
};

/** Shows what was kept of a place, but for what its `outbox` has, and deletes
 *  the files that nothing is left of, there (`held`) or here. */
export const restoreParcels = async (place: string, outbox: Outbox, held: ReadonlySet<string>): Promise<void> => {
  let all: readonly Parcel[] | null = null;
  try {
    all = JSON.parse((await readSaved(place, "parcels")) ?? "[]") as Parcel[];
  } catch (e) {
    console.warn("the messages with files couldn’t be read:", e);
  }
  if (!placeOf(place)) return;
  const left = (all ?? NO_PARCELS).filter((p) => !outbox.some((m) => m.id === p.id)).map((p) => askedAnew(place, p));
  useParcels.setState({ [place]: left });
  if (!all) return;
  if (left.length < all.length) await save(place, "parcels", left).catch(unkept);
  const files = left.flatMap((p) => p.files.map((f) => f.id));
  await keepOnlyFiles(place, [...files, ...held]).catch((e: unknown) => console.warn("old files weren’t deleted yet:", e));
};

export const forgetParcelsOf = (place: string, agent: string): Promise<void> => takeBack(place, (p) => p.agent === agent);

export const forgetParcels = (place: string): void => {
  clearTimeout(retries.get(place));
  retries.delete(place);
  parcelsAt(place).forEach((p) => tries.delete(p.id));
  useParcels.setState((all) => without(all, (id) => id === place), true);
};
