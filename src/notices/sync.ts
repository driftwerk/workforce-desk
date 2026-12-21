import { create } from "zustand";
import type { HistoryRow, Ringing } from "../alarms/alarm";
import { dismiss, settleNotices, useAlarms } from "../alarms/store";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { useDesk } from "../hub/store";
import { useHost } from "../shell/host";
import { useUi } from "../shell/ui";
import { historyOf, NOTICES_FEATURE, type NoticeAction, type Show } from "./api";

// Your notifications across your hubs, as this computer follows them: how
// many wait for you on each, and a count that moves each time a hub says
// any of yours moved, so what shows them reads them again. What you do
// with one here is told its hub, which tells your other computers; what
// was done with one elsewhere closes its pop-up here.

/** Whose notifications History shows: every agent's, or one's on its hub. */
export type Whose = { hubId: string; agentId: string } | null;

interface Notices {
  /** How many of yours wait for you, by hub. */
  unseen: Record<string, number>;
  /** Moves each time a hub says any of yours moved. */
  moved: number;
  /** What History shows. */
  show: Show;
  whose: Whose;
}

export const useNotices = create<Notices>(() => ({ unseen: {}, moved: 0, show: "all", whose: null }));

/** Your hubs that keep notifications. */
export const noticeHubs = (s: { hubs: readonly HubAccount[]; hubFeatures: Record<string, ReadonlySet<string>> }): HubAccount[] =>
  s.hubs.filter((h) => s.hubFeatures[h.id]?.has(NOTICES_FEATURE));

const hubOf = (hubId: string): HubAccount | undefined => useChat.getState().hubs.find((h) => h.id === hubId);

const warn = (what: string) => (e: unknown) => console.warn(`couldn’t ${what}:`, e);

/** Reads how many of yours wait for you on `hub`. */
const readUnseen = async (hub: HubAccount): Promise<void> => {
  const { unseen } = await historyOf(hub).page({ show: "unseen", limit: 1 });
  useNotices.setState((s) => (s.unseen[hub.id] === unseen ? s : { unseen: { ...s.unseen, [hub.id]: unseen } }));
};

/** `hub` says yours moved, or its link opened again (whatever moved while
 *  it was down): what shows them reads them again, the count is read, and
 *  what was answered elsewhere closes. */
export function noticesMoved(hub: HubAccount): void {
  useNotices.setState((s) => ({ moved: s.moved + 1 }));
  void readUnseen(hub).catch(warn(`read your notifications on ${hub.label}`));
  void settleNotices(hub.id);
}

/** Tells hub `hubId` what you did with its notification `id`, on this
 *  computer: the first Open or Dismiss anywhere wins. A hub that can't be
 *  told now leaves it unseen there, so it shows in History. */
export function actOn(hubId: string, id: string, action: NoticeAction): void {
  const hub = hubOf(hubId);
  if (!hub) return;
  void historyOf(hub)
    .act(id, action, useHost.getState().computerName)
    .then(() => readUnseen(hub))
    .catch(warn(`tell ${hub.label} the notification was ${action}`));
}

/** The row of your History pop-up `r` is: a notification's, or a
 *  reminder's its hub kept; never a trial's. */
const rowOf = (r: Ringing): HistoryRow | undefined => (r.trial ? undefined : (r.notice ?? r.historyRow));

/** Tells the hub of pop-up `r`'s row in your History what you did with it. */
export function told(r: Ringing, action: Exclude<NoticeAction, "seen">): void {
  const row = rowOf(r);
  if (row) actOn(row.hubId, row.id, action);
}

/** Answers pop-up `id` here, and tells its hub when it is a row of your
 *  History. */
export function answer(id: string, action: Exclude<NoticeAction, "seen">): void {
  const r = useAlarms.getState().ringing.find((x) => x.id === id);
  dismiss(id);
  if (r) told(r, action);
}

/** Closes the pop-up of hub `hubId`'s row `id` of your History, answered
 *  there. */
export const closeShown = (hubId: string, id: string): void =>
  useAlarms
    .getState()
    .ringing.filter((r) => {
      const row = rowOf(r);
      return row?.hubId === hubId && row.id === id;
    })
    .forEach((r) => dismiss(r.id));

/** Opens History at `whose`'s notifications. */
export const showHistory = (whose: Whose): void => {
  useNotices.setState({ whose, show: "all" });
  useUi.getState().closeSettings();
  useDesk.getState().setView("notices");
};

/** For a test: forget what was read. */
export const resetNotices = (): void => useNotices.setState({ unseen: {}, moved: 0, show: "all", whose: null });
