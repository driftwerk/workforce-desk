import { create } from "zustand";
import { textOf, type HubMessage } from "../chat/history";
import { useChat } from "../chat/store";
import { agentKey } from "../chat/types";
import { sourceKey } from "../hubs/drain";
import { useDesk } from "../hub/store";
import { deskState } from "../restore/boot";
import { useSettings } from "../settings/store";
import { isRinging, ringing, snoozesLeft, type Ringing } from "./alarm";

// What rings on Desk, newest first, and what is snoozed, kept on this
// computer so a snooze outlasts Desk quitting. Only the main window rings.

/** A snoozed alarm and when it rings again (ms). */
export interface Snoozed {
  alarm: Ringing;
  due: number;
}

interface Alarms {
  ringing: Ringing[];
  snoozed: Snoozed[];
}

export const useAlarms = create<Alarms>(() => ({ ringing: [], snoozed: [] }));

export const SNOOZED_KEY = "alarms.snoozed";

/** How long after it fired a firing Desk only now hears of (it was asleep,
 *  or away from its hub) still rings. */
export const LATE_MS = 30 * 60_000;

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** The firings already rung, by key. */
const rung = new Set<string>();

const keep = (snoozed: readonly Snoozed[]) => (snoozed.length ? deskState.set(SNOOZED_KEY, snoozed) : deskState.remove(SNOOZED_KEY));

/** Rings `r`, unless it already is. */
export function raise(r: Ringing): void {
  useAlarms.setState((s) => (s.ringing.some((x) => x.id === r.id) ? s : { ringing: [r, ...s.ringing] }));
}

export function dismiss(id: string): void {
  useAlarms.setState((s) => ({ ringing: s.ringing.filter((r) => r.id !== id) }));
}

const wake = (id: string) => {
  timers.delete(id);
  const due = useAlarms.getState().snoozed.find((s) => s.alarm.id === id);
  if (!due) return;
  const snoozed = useAlarms.getState().snoozed.filter((s) => s !== due);
  useAlarms.setState({ snoozed });
  keep(snoozed);
  raise({ ...due.alarm, at: Date.now() });
};

const arm = ({ alarm, due }: Snoozed) => {
  clearTimeout(timers.get(alarm.id));
  timers.set(
    alarm.id,
    setTimeout(() => wake(alarm.id), Math.max(0, due - Date.now())),
  );
};

/** Puts `id` off for its snooze, while it has snoozes left. */
export function snooze(id: string, now = Date.now()): void {
  const { ringing: all, snoozed } = useAlarms.getState();
  const r = all.find((x) => x.id === id);
  if (!r || !snoozesLeft(r)) return;
  const put: Snoozed = { alarm: { ...r, snoozed: r.snoozed + 1 }, due: now + r.snoozeMinutes * 60_000 };
  const next = [...snoozed.filter((s) => s.alarm.id !== id), put];
  useAlarms.setState({ ringing: all.filter((x) => x !== r), snoozed: next });
  keep(next);
  arm(put);
}

const isSnoozed = (v: unknown): v is Snoozed =>
  typeof v === "object" && v !== null && isRinging((v as Snoozed).alarm) && typeof (v as Snoozed).due === "number";

/** Takes up what was snoozed when Desk last ran: what fell due meanwhile
 *  rings now. */
export function restoreSnoozed(): () => void {
  const kept = deskState.get(SNOOZED_KEY);
  const snoozed = Array.isArray(kept) ? kept.filter(isSnoozed) : [];
  useAlarms.setState({ snoozed });
  snoozed.forEach(arm);
  return () => {
    timers.forEach(clearTimeout);
    timers.clear();
  };
}

/** Rings each of `messages`, drained from `agentId`'s conversations on
 *  hub `hubId`, that is a reminder's or job's firing of the last
 *  `LATE_MS`, once. */
export function alarmsFrom(hubId: string, agentId: string, messages: readonly HubMessage[], now = Date.now()): void {
  if (useDesk.getState().detached) return;
  const agent = useChat.getState().roster.find((a) => a.hubId === hubId && a.id === agentId);
  const key = agent ? agentKey(agent) : `${hubId}/${agentId}`;
  const { agentAlarms } = useSettings.getState();
  for (const m of messages) {
    const alarm = m.mark?.alarm;
    const id = sourceKey(hubId, agentId, m.id);
    if (!alarm || rung.has(id) || !(now - Date.parse(m.at ?? "") <= LATE_MS)) continue;
    rung.add(id);
    const r = ringing(agentAlarms, { id, kind: m.mark?.delivery, agent: agent?.name ?? agentId, agentKey: key, text: textOf(m), alarm }, now);
    if (r) raise(r);
  }
}

/** Whether the firing `id` is ringing with a sound: its alarm says it. */
export const ringsAloud = (id: string): boolean => useAlarms.getState().ringing.some((r) => r.id === id && r.sound !== "silent");

/** For a test: forget what rang and what is snoozed. */
export const resetAlarms = (): void => {
  timers.forEach(clearTimeout);
  timers.clear();
  rung.clear();
  useAlarms.setState({ ringing: [], snoozed: [] });
};
