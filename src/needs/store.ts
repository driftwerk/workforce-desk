import { create } from "zustand";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { engineListeners, useDesk, type EngineEvent } from "../hub/store";
import { isCliDialog } from "../session/pending";
import { useUi } from "../shell/ui";
import { plainError } from "../ui/plainError";
import { NEEDS_FEATURE, needsOf, type Need, type NeedAct } from "./api";
import { heldKeyOf } from "./list";
import type { GroupId } from "./page";

// Your Needs you list across your hubs, as this computer follows it: read
// again each time a hub says your notifications moved (it does whenever an
// item is added, popped up or settled), when its link opens, and once a
// minute while Desk runs. What you do with one is told its hub, which
// settles its popups on every computer.

/** One item, and the hub that keeps it. */
export interface Held {
  hubId: string;
  need: Need;
}

/** The item open in Needs you. */
export interface Picked {
  hubId: string;
  id: string;
}

interface NeedsYou {
  /** Each hub's list, in its own order. */
  items: Record<string, Need[]>;
  picked: Picked | null;
  /** How each hub's last read went: null once read, else why it couldn't
   *  be. A hub not read yet isn't in it. */
  reads: Record<string, string | null>;
  /** The hubs whose list is being read now. */
  reading: Record<string, true>;
  /** What was just answered here, by `hub/id`: out of the list until its
   *  hub says how it went. */
  settling: Record<string, true>;
  /** Why what was answered here wasn't taken, by `hub/id`. */
  refused: Record<string, string>;
  /** What was settled here and may be taken back, by `hub/id`, for
   *  `UNDO_MS`. */
  undoable: Record<string, Held>;
}

const NONE: NeedsYou = { items: {}, picked: null, reads: {}, reading: {}, settling: {}, refused: {}, undoable: {} };

export const useNeedsYou = create<NeedsYou>(() => NONE);

/** How long what was settled here can be taken back from its row. */
export const UNDO_MS = 10_000;

const without = <V>(record: Record<string, V>, key: string): Record<string, V> => Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

/** How often the lists are read again while nothing says they moved. */
export const READ_EVERY_MS = 60_000;

/** Your hubs that keep a Needs you list. */
export const needsHubs = (s: { hubs: readonly HubAccount[]; hubFeatures: Record<string, ReadonlySet<string>> }): HubAccount[] =>
  s.hubs.filter((h) => s.hubFeatures[h.id]?.has(NEEDS_FEATURE));

const hubOf = (hubId: string): HubAccount | undefined => useChat.getState().hubs.find((h) => h.id === hubId);

const kept = (hubId: string, items: Need[]): void => useNeedsYou.setState((s) => ({ items: { ...s.items, [hubId]: items } }));

/** How many reads of the lists have begun. */
let readsBegun = 0;

/** Each item as an act here left it, by `hub/id`, and how many reads had
 *  begun by then: a read begun before is older than it. */
const acted = new Map<string, { hubId: string; after: number; need: Need }>();

/** Each hub's newest read kept, by when it began. */
const landed = new Map<string, number>();

/** `read`, the list of hub `hubId` its `begun`th read had, less what an
 *  act here left newer since that read began; null when a read begun
 *  after it was kept first. */
const fresher = (hubId: string, read: Need[], begun: number): Need[] | null => {
  if (begun < (landed.get(hubId) ?? 0)) return null;
  landed.set(hubId, begun);
  for (const [key, a] of acted) if (a.hubId === hubId && a.after < begun) acted.delete(key);
  return read.map((x) => acted.get(heldKeyOf(hubId, x.id))?.need ?? x);
};

/** Reads `hub`'s list again, when it keeps one. A hub that refuses (its
 *  Desk routes are its administrators') keeps none for you: it is left out
 *  quietly, never said to have failed. */
export async function needsMoved(hub: HubAccount): Promise<void> {
  if (!useChat.getState().hubFeatures[hub.id]?.has(NEEDS_FEATURE)) return;
  const begun = ++readsBegun;
  useNeedsYou.setState((s) => ({ reading: { ...s.reading, [hub.id]: true } }));
  try {
    const read = fresher(hub.id, await needsOf(hub).list(), begun);
    if (read) kept(hub.id, read);
    useNeedsYou.setState((s) => ({ reads: { ...s.reads, [hub.id]: null } }));
  } catch (e) {
    if (e instanceof HubError && e.status === 403) {
      console.debug(`${hub.label} keeps no Needs you list for you:`, e);
      const none = fresher(hub.id, [], begun);
      if (none) kept(hub.id, none);
      useNeedsYou.setState((s) => ({ reads: { ...s.reads, [hub.id]: null } }));
      return;
    }
    console.warn(`couldn’t read what needs you on ${hub.label}:`, e);
    useNeedsYou.setState((s) => ({ reads: { ...s.reads, [hub.id]: plainError(e) } }));
  } finally {
    useNeedsYou.setState((s) => ({ reading: without(s.reading, hub.id) }));
  }
}

/** Reads every hub's list again. */
export const readAllNeeds = (): Promise<void> => Promise.all(needsHubs(useChat.getState()).map(needsMoved)).then(() => undefined);

/** The reads of a hub's list an item drawn here waits on, by hub. */
const lookups = new Map<string, Promise<boolean>>();

/** Reads the list of `hubId` before what it offers is known here: whether
 *  it is worth asking again, as it is unless the hub answered or keeps
 *  none. */
const readUnfollowed = async (hub: HubAccount): Promise<boolean> => {
  const begun = ++readsBegun;
  try {
    const read = fresher(hub.id, await needsOf(hub).list(), begun);
    if (read) kept(hub.id, read);
    return false;
  } catch (e) {
    console.warn(`couldn’t read what needs you on ${hub.label}:`, e);
    return !(e instanceof HubError && (e.status === 403 || e.status === 404));
  }
};

/** Reads the list of `hubId` for item `id`, when it isn't known here:
 *  whether to look again. Nothing else reads the lists again in a grid's
 *  own window, so a read that fails is for the caller to try again. What a
 *  hub offers is known there only once a chat on it has connected: before
 *  that its list is asked for anyway. */
export async function lookForNeed(hubId: string, id: string): Promise<boolean> {
  const known = () => !!useNeedsYou.getState().items[hubId]?.some((x) => x.id === id);
  await lookups.get(hubId);
  const hub = hubOf(hubId);
  if (!hub || known()) return false;
  const read =
    lookups.get(hubId) ??
    (useChat.getState().hubFeatures[hubId] ? needsMoved(hub).then(() => !!useNeedsYou.getState().reads[hubId]) : readUnfollowed(hub)).finally(() => lookups.delete(hubId));
  lookups.set(hubId, read);
  return read;
}

/** The wait before a hub's list is looked for again, by hub. */
const waits = new Map<string, Promise<void>>();

/** Until the list of `hubId` is to be looked for again: one wait for every
 *  item drawn here, so they share the read after it. */
export const untilLookedAgain = (hubId: string): Promise<void> => {
  const wait = waits.get(hubId) ?? new Promise<void>((r) => setTimeout(r, READ_EVERY_MS)).finally(() => waits.delete(hubId));
  waits.set(hubId, wait);
  return wait;
};

/** The dialog each session's CLI shows before it starts that a read of
 *  the lists followed, by session. */
const dialogsRead = new Map<string, string>();

/** A session its CLI's own dialog holds is in your list as it starts to
 *  wait, and out of it once the dialog is gone: the lists are read at
 *  once, once each way. */
export const dialogHeard = (e: EngineEvent): void => {
  if (e.type !== "session") return;
  const { id, pending } = e.session;
  const dialog = pending && isCliDialog(pending) ? pending.id : undefined;
  if (dialogsRead.get(id) === dialog) return;
  if (dialog) dialogsRead.set(id, dialog);
  else dialogsRead.delete(id);
  void readAllNeeds();
};
engineListeners.add(dialogHeard);

/** Every item across your hubs: the blocking ones, then the follow-ups,
 *  then the snoozed, then those settled lately, each hub's order kept
 *  within each. */
export const allNeeds = (items: Record<string, Need[]>): Held[] => {
  const all = Object.entries(items).flatMap(([hubId, needs]) => needs.map((need) => ({ hubId, need })));
  const rank = ({ need }: Held): number => (need.state === "open" ? (need.blocking ? 0 : 1) : need.state === "snoozed" ? 2 : 3);
  return all.map((h, i) => ({ h, i })).sort((a, b) => rank(a.h) - rank(b.h) || a.i - b.i).map(({ h }) => h);
};

/** The item `picked`, as it stands. */
export const pickedNeed = (s: Pick<NeedsYou, "items" | "picked">): Held | null => {
  const need = s.picked && s.items[s.picked.hubId]?.find((x) => x.id === s.picked!.id);
  return need ? { hubId: s.picked!.hubId, need } : null;
};

/** Opens Needs you's page: everything that waits on you, none picked. */
export function openNeedsPage(): void {
  useNeedsYou.setState({ picked: null });
  useUi.getState().closeSettings();
  useDesk.getState().setView("needs");
}

/** Opens item `id` of hub `hubId` in Needs you, reading its hub when the
 *  item isn't known here yet. */
export function openNeed(hubId: string, id: string): void {
  useNeedsYou.setState({ picked: { hubId, id } });
  useUi.getState().closeSettings();
  useDesk.getState().setView("needs");
  const hub = hubOf(hubId);
  if (hub && !useNeedsYou.getState().items[hubId]?.some((x) => x.id === id)) void needsMoved(hub);
}

/** Does `act` with item `id` on hub `hubId`: the item as it stands after,
 *  kept in place. One already settled elsewhere reads its hub again, and
 *  the hub's refusal is thrown in its words. */
export async function actOnNeed(hubId: string, id: string, act: NeedAct & { revision?: string }): Promise<void> {
  const hub = hubOf(hubId);
  if (!hub) throw new Error("That workspace isn’t paired any more.");
  try {
    const now = await needsOf(hub).act(id, act);
    acted.set(heldKeyOf(hubId, id), { hubId, after: readsBegun, need: now });
    useNeedsYou.setState((s) => ({ items: { ...s.items, [hubId]: (s.items[hubId] ?? []).map((x) => (x.id === id ? now : x)) } }));
  } catch (e) {
    if (e instanceof HubError && (e.status === 404 || e.status === 409)) await needsMoved(hub);
    throw e;
  }
}

/** Offers, from its row, to take back how `held` was settled here, for
 *  `UNDO_MS`. */
const offerUndo = (key: string, held: Held): void => {
  useNeedsYou.setState((s) => ({ undoable: { ...s.undoable, [key]: held } }));
  setTimeout(
    () => useNeedsYou.setState((s) => (s.undoable[key] === held ? { undoable: without(s.undoable, key), refused: without(s.refused, key) } : s)),
    UNDO_MS,
  );
};

/** Answers `need`, kept on `hubId`, from its row, as it was read, once:
 *  the row leaves at once, and comes back with the hub's refusal in its
 *  words when it isn't taken. What can be taken back can be, from its row,
 *  a while. */
export async function settleNeed(hubId: string, need: Need, act: NeedAct): Promise<void> {
  const key = heldKeyOf(hubId, need.id);
  if (useNeedsYou.getState().settling[key]) return;
  useNeedsYou.setState((s) => ({ settling: { ...s.settling, [key]: true }, refused: without(s.refused, key) }));
  try {
    await actOnNeed(hubId, need.id, need.revision ? { ...act, revision: need.revision } : act);
    const now = useNeedsYou.getState().items[hubId]?.find((x) => x.id === need.id);
    if (now?.undo) offerUndo(key, { hubId, need: now });
  } catch (e) {
    useNeedsYou.setState((s) => ({ refused: { ...s.refused, [key]: plainError(e) } }));
  } finally {
    useNeedsYou.setState((s) => ({ settling: without(s.settling, key) }));
  }
}

/** Takes back how `held` was settled here: offered again, with the hub's
 *  refusal, when it can't be. */
export async function undoNeed(held: Held): Promise<void> {
  const key = heldKeyOf(held.hubId, held.need.id);
  useNeedsYou.setState((s) => ({ undoable: without(s.undoable, key), refused: without(s.refused, key) }));
  try {
    await actOnNeed(held.hubId, held.need.id, { act: "undo" });
  } catch (e) {
    offerUndo(key, held);
    useNeedsYou.setState((s) => ({ refused: { ...s.refused, [key]: plainError(e) } }));
  }
}

/** Which of Needs you's groups were opened or folded, and how far down its
 *  page was, kept while an item is looked at so going back finds it as it
 *  was left. */
export const usePageLeft = create<{ open: Partial<Record<GroupId, boolean>>; top: number }>(() => ({ open: {}, top: 0 }));

/** For a test: forget what was read. */
export const resetNeeds = (): void => {
  dialogsRead.clear();
  acted.clear();
  landed.clear();
  waits.clear();
  usePageLeft.setState({ open: {}, top: 0 });
  useNeedsYou.setState(NONE);
};
