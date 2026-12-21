import { create } from "zustand";
import { textOf, type HubMessage } from "../chat/history";
import { useChat } from "../chat/store";
import { agentKey, hubShown } from "../chat/types";
import { sourceKey } from "../hubs/drain";
import { historyOf } from "../notices/api";
import { useDesk } from "../hub/store";
import { deskState } from "../restore/boot";
import { useSettings } from "../settings/store";
import { keptRinging, notifying, ringing, rowOf, snoozeMs, snoozesLeft, type Ringing } from "./alarm";

// What rings on Desk, newest first, and what is snoozed, kept on this
// computer so both outlast Desk quitting. Only the main window rings.

/** A snoozed alarm and when it rings again (ms). */
export interface Snoozed {
  alarm: Ringing;
  due: number;
}

/** A notification sent while this Desk was away from its hub, by
 *  `hub/notification`, and when it was sent (ms). */
export interface Away {
  key: string;
  sentAt: number;
}

interface Alarms {
  ringing: Ringing[];
  snoozed: Snoozed[];
  away: Away[];
}

export const useAlarms = create<Alarms>(() => ({ ringing: [], snoozed: [], away: [] }));

export const SNOOZED_KEY = "alarms.snoozed";
export const RINGING_KEY = "alarms.ringing";
export const AWAY_KEY = "notices.away";

/** How long after it fired a firing Desk only now hears of (it was asleep,
 *  or away from its hub) still rings. */
export const LATE_MS = 30 * 60_000;

/** How long after it was sent a notification Desk only now hears of still
 *  pops up, silent, as missed: an older one waits in History. */
export const MISSED_MS = 24 * 60 * 60_000;

/** How long History keeps a notification, and so whether it was sent while
 *  Desk was away. */
const KEPT_MS = 30 * 24 * 60 * 60_000;

const awayKey = (hubId: string, noticeId: string): string => `${hubId}/${noticeId}`;

/** Whether `away` says hub `hubId`'s notification `noticeId` was sent while
 *  this Desk was away from its hub. */
export const sentAway = (away: readonly Away[], hubId: string, noticeId: string): boolean => away.some((a) => a.key === awayKey(hubId, noticeId));

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** The firings already rung, by key, and when each fired: one older than
 *  `MISSED_MS` never rings again anyway, so it is forgotten. */
const rung = new Map<string, number>();

const store = (key: string, list: readonly unknown[]) => (list.length ? deskState.set(key, list) : deskState.remove(key));
/** Keeps what is snoozed on this computer: a trial never outlasts Desk. */
const keep = (snoozed: readonly Snoozed[]) => store(SNOOZED_KEY, snoozed.filter((s) => !s.alarm.trial));

/** What rings here, and what waits out its snooze. */
export const pending = (): Ringing[] => {
  const { ringing: all, snoozed } = useAlarms.getState();
  return [...all, ...snoozed.map((s) => s.alarm)];
};

/** Rings `r`, unless it already is. */
export function raise(r: Ringing): void {
  useAlarms.setState((s) => (s.ringing.some((x) => x.id === r.id) ? s : { ringing: [r, ...s.ringing] }));
}

/** Answers `id`: it stops ringing, or waiting out its snooze. */
export function dismiss(id: string): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const { ringing: all, snoozed } = useAlarms.getState();
  const left = snoozed.filter((s) => s.alarm.id !== id);
  useAlarms.setState({ ringing: all.filter((r) => r.id !== id), snoozed: left });
  if (left.length !== snoozed.length) keep(left);
}

/** Rings `id` again: its snooze is up, or cut short. */
export function ringNow(id: string): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const due = useAlarms.getState().snoozed.find((s) => s.alarm.id === id);
  if (!due) return;
  const snoozed = useAlarms.getState().snoozed.filter((s) => s !== due);
  useAlarms.setState({ snoozed });
  keep(snoozed);
  raise({ ...due.alarm, at: Date.now() });
}

const arm = ({ alarm, due }: Snoozed) => {
  clearTimeout(timers.get(alarm.id));
  timers.set(
    alarm.id,
    setTimeout(() => ringNow(alarm.id), Math.max(0, due - Date.now())),
  );
};

/** Puts `id` off for its snooze, while it has snoozes left. */
export function snooze(id: string, now = Date.now()): void {
  const { ringing: all, snoozed } = useAlarms.getState();
  const r = all.find((x) => x.id === id);
  if (!r || !snoozesLeft(r)) return;
  const put: Snoozed = { alarm: { ...r, snoozed: r.snoozed + 1 }, due: now + snoozeMs(r) };
  const next = [...snoozed.filter((s) => s.alarm.id !== id), put];
  useAlarms.setState({ ringing: all.filter((x) => x !== r), snoozed: next });
  keep(next);
  arm(put);
}

const snoozedOf = (v: unknown): Snoozed | null => {
  const s = v as Partial<Snoozed> | null;
  const alarm = typeof s === "object" && s !== null && typeof s.due === "number" ? keptRinging(s.alarm) : null;
  return alarm && { alarm, due: s!.due! };
};

const awayOf = (v: unknown): Away | null => {
  const a = v as Partial<Away> | null;
  return typeof a === "object" && a !== null && typeof a.key === "string" && typeof a.sentAt === "number" ? { key: a.key, sentAt: a.sentAt } : null;
};

const kept = <T,>(key: string, read: (v: unknown) => T | null): T[] => {
  const list = deskState.get(key);
  return Array.isArray(list) ? list.map(read).filter((x): x is T => x !== null) : [];
};

/** Takes up what rang and was snoozed when Desk last ran: what still rang
 *  rings again, what fell due meanwhile rings now, and the rest when due.
 *  Keeps what rings from then on. */
export function restoreAlarms(): () => void {
  const snoozed = kept(SNOOZED_KEY, snoozedOf);
  useAlarms.setState((s) => ({
    ringing: [...s.ringing, ...kept(RINGING_KEY, keptRinging).filter((r) => !s.ringing.some((x) => x.id === r.id))],
    snoozed,
    away: kept(AWAY_KEY, awayOf),
  }));
  snoozed.forEach(arm);
  const unsubscribe = useAlarms.subscribe((s, was) => {
    if (s.ringing !== was.ringing) store(RINGING_KEY, s.ringing.filter((r) => !r.trial));
    if (s.away !== was.away) store(AWAY_KEY, s.away);
  });
  return () => {
    unsubscribe();
    timers.forEach(clearTimeout);
    timers.clear();
  };
}

/** Rings each of `messages`, drained from `agentId`'s conversations on
 *  hub `hubId`, once: a reminder's or job's firing of the last `LATE_MS`;
 *  an agent's notification nobody answered, here or elsewhere, sounding
 *  within `LATE_MS` and silent, as missed, within `MISSED_MS` (an older
 *  one waits in History). A notification heard later than `LATE_MS` was
 *  sent while this Desk was away, which History says once it is missed. */
export function alarmsFrom(hubId: string, agentId: string, messages: readonly HubMessage[], now = Date.now()): void {
  if (useDesk.getState().detached) return;
  const { roster, hubs } = useChat.getState();
  const agent = roster.find((a) => a.hubId === hubId && a.id === agentId);
  const key = agent ? agentKey(agent) : `${hubId}/${agentId}`;
  const name = agent?.name ?? agentId;
  const hub = hubShown(hubs, hubId);
  const { agentAlarms, agentNotices } = useSettings.getState();
  for (const [id, at] of rung) if (now - at > MISSED_MS) rung.delete(id);
  const heard: Ringing[] = [];
  const away: Away[] = [];
  for (const m of messages) {
    const { alarm, notification } = m.mark ?? {};
    const id = sourceKey(hubId, agentId, m.id);
    const at = Date.parse(m.at ?? "");
    const age = now - at;
    if (notification?.id && age > LATE_MS && age <= KEPT_MS) away.push({ key: awayKey(hubId, notification.id), sentAt: at });
    if (!(alarm || notification) || rung.has(id) || !(age <= (notification ? MISSED_MS : LATE_MS))) continue;
    rung.set(id, at);
    if (notification) {
      const r = notifying(agentNotices[key] ?? {}, { id, hubId, agentId, agent: name, hub, agentKey: key, messageId: m.id, notification, sentAt: at }, now, age > LATE_MS);
      if (r) heard.push(r);
    } else {
      const historyRow = alarm?.notice ? { hubId, id: alarm.notice } : undefined;
      const r = alarm && ringing(agentAlarms, { id, kind: m.mark?.delivery, agent: name, hub, agentKey: key, text: textOf(m), alarm, historyRow }, now);
      if (r?.historyRow) heard.push(r);
      else if (r) raise(r);
    }
  }
  if (away.length) markAway(away, now);
  void settleNotices(hubId, heard);
}

/** Notes `away` as sent while this Desk was away, forgetting what History
 *  no longer keeps. */
const markAway = (away: readonly Away[], now: number): void =>
  useAlarms.setState((s) => {
    const fresh = away.filter((a) => !s.away.some((x) => x.key === a.key));
    return fresh.length ? { away: [...s.away, ...fresh].filter((a) => now - a.sentAt <= KEPT_MS) } : s;
  });

/** Asks hub `hubId` how the rows of your History it pops up stand, those
 *  just `heard` and those ringing or snoozed already: rings each heard one
 *  nobody has answered or seen yet, and closes each shown one answered,
 *  seen or deleted here or elsewhere since. Every heard one rings when it
 *  can't say, so none is lost to a hub that didn't answer. */
export async function settleNotices(hubId: string, heard: readonly Ringing[] = []): Promise<void> {
  const shown = pending().filter((r) => rowOf(r)?.hubId === hubId);
  const ids = [...heard, ...shown].flatMap((r) => rowOf(r)?.id ?? []);
  if (!ids.length) return;
  const hub = useChat.getState().hubs.find((h) => h.id === hubId);
  const stands = hub
    ? await historyOf(hub)
        .states(ids)
        .then(
          (notices) => new Map(notices.map((n) => [n.id, n.state])),
          (e: unknown) => (console.warn(`couldn’t read how your notifications on ${hub.label} stand:`, e), null),
        )
    : null;
  const unanswered = (r: Ringing) => !stands || stands.get(rowOf(r)?.id ?? "") === "unseen";
  shown.filter((r) => !unanswered(r)).forEach((r) => dismiss(r.id));
  heard.filter(unanswered).forEach(raise);
}

/** Whether the firing `id` is ringing with a sound: its alarm says it. */
export const ringsAloud = (id: string): boolean => useAlarms.getState().ringing.some((r) => r.id === id && r.sound !== "silent");

/** For a test: forget what rang and what is snoozed. */
export const resetAlarms = (): void => {
  timers.forEach(clearTimeout);
  timers.clear();
  rung.clear();
  useAlarms.setState({ ringing: [], snoozed: [], away: [] });
};
