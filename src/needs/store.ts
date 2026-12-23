import { create } from "zustand";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { engineListeners, useDesk, type EngineEvent } from "../hub/store";
import { isCliDialog } from "../session/pending";
import { useUi } from "../shell/ui";
import { NEEDS_FEATURE, needsOf, type Need, type NeedAct } from "./api";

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
}

export const useNeedsYou = create<NeedsYou>(() => ({ items: {}, picked: null }));

/** How often the lists are read again while nothing says they moved. */
export const READ_EVERY_MS = 60_000;

/** Your hubs that keep a Needs you list. */
export const needsHubs = (s: { hubs: readonly HubAccount[]; hubFeatures: Record<string, ReadonlySet<string>> }): HubAccount[] =>
  s.hubs.filter((h) => s.hubFeatures[h.id]?.has(NEEDS_FEATURE));

const hubOf = (hubId: string): HubAccount | undefined => useChat.getState().hubs.find((h) => h.id === hubId);

const kept = (hubId: string, items: Need[]): void => useNeedsYou.setState((s) => ({ items: { ...s.items, [hubId]: items } }));

/** Reads `hub`'s list again, when it keeps one. */
export async function needsMoved(hub: HubAccount): Promise<void> {
  if (!useChat.getState().hubFeatures[hub.id]?.has(NEEDS_FEATURE)) return;
  try {
    kept(hub.id, await needsOf(hub).list());
  } catch (e) {
    console.warn(`couldn’t read what needs you on ${hub.label}:`, e);
  }
}

/** Reads every hub's list again. */
export const readAllNeeds = (): Promise<void> => Promise.all(needsHubs(useChat.getState()).map(needsMoved)).then(() => undefined);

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
export const pickedNeed = (s: NeedsYou): Held | null => {
  const need = s.picked && s.items[s.picked.hubId]?.find((x) => x.id === s.picked!.id);
  return need ? { hubId: s.picked!.hubId, need } : null;
};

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
export async function actOnNeed(hubId: string, id: string, act: NeedAct): Promise<void> {
  const hub = hubOf(hubId);
  if (!hub) throw new Error("That workspace isn’t paired any more.");
  try {
    const now = await needsOf(hub).act(id, act);
    useNeedsYou.setState((s) => ({ items: { ...s.items, [hubId]: (s.items[hubId] ?? []).map((x) => (x.id === id ? now : x)) } }));
  } catch (e) {
    if (e instanceof HubError && (e.status === 404 || e.status === 409)) await needsMoved(hub);
    throw e;
  }
}

/** For a test: forget what was read. */
export const resetNeeds = (): void => {
  dialogsRead.clear();
  useNeedsYou.setState({ items: {}, picked: null });
};
