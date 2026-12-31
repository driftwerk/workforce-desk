import { create } from "zustand";
import { textOf, type HubMessage } from "../chat/history";
import { useChat } from "../chat/store";
import { agentKey, hubShown, type HubAccount } from "../chat/types";
import { sourceKey } from "../hubs/drain";
import { historyOf } from "../notices/api";
import { splitKey } from "../hub/machines";
import { useDesk } from "../hub/store";
import { mutesKnown, onceMuteKnown } from "../notices/mutes";
import { needsMoved, useNeedsYou } from "../needs/store";
import { deskState } from "../restore/boot";
import { useSettings } from "../settings/store";
import { onLevels } from "../unread/prefs";
import { onWrote } from "../unread/wrote";
import { joins, keptRinging, notifying, partsOf, ringing, rowOf, snoozeMs, snoozesLeft, together, type Ringing } from "./alarm";
import { quieted } from "./quiet";

// What rings on Desk, newest first, and what is snoozed, kept on this
// computer so both outlast Desk quitting. Only the main window rings.
//
// A notification pops up only while it is live: heard as it was delivered,
// or within `LIVE_MS` of being sent, and still waiting on you. What a link's
// catch-up finds older is never replayed one by one: once every link has
// caught up, what of it still waits on you pops up once, together, as what
// came while you were away. Whatever comes while a popup shows joins it, so
// there is one, with a count, and it makes no more sound. A reminder or job
// rings on its own, with its snooze: `frontOf` shows one of all that is up.
//
// Nothing pops up of an agent, room or session whose notifications are off
// (`quieted`), by any of these ways in, and turning one off takes down what
// shows of it.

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

/** How long after it was sent a notification Desk hears of other than as
 *  it was delivered still pops up on its own: an older one waits in Needs
 *  you and History. */
export const LIVE_MS = 120_000;

/** How long after the last catch-up heard of something older what came
 *  while you were away is told: every hub's link catches up on its own. */
export const AWAY_SETTLE_MS = 5_000;

/** How long Desk remembers what it took up to pop, so a restart never pops
 *  it again; anything older a catch-up finds waits in History. */
export const TAKEN_KEPT_MS = 7 * 24 * 60 * 60_000;
const TAKEN_MOST = 2_000;
export const TAKEN_KEY = "alarms.taken";

/** How long History keeps a notification, and so whether it was sent while
 *  Desk was away. */
const KEPT_MS = 30 * 24 * 60 * 60_000;

const awayKey = (hubId: string, noticeId: string): string => `${hubId}/${noticeId}`;

/** Whether `away` says hub `hubId`'s notification `noticeId` was sent while
 *  this Desk was away from its hub. */
export const sentAway = (away: readonly Away[], hubId: string, noticeId: string): boolean => away.some((a) => a.key === awayKey(hubId, noticeId));

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** The firings already taken up to pop, by key, and when each fired, as
 *  kept on this computer: one older than `TAKEN_KEPT_MS` is forgotten. */
let taken: Map<string, number> | null = null;

const takenOf = (v: unknown): [string, number] | null => {
  const t = v as { key?: unknown; at?: unknown } | null;
  return typeof t === "object" && t !== null && typeof t.key === "string" && typeof t.at === "number" ? [t.key, t.at] : null;
};

const takenNow = (): Map<string, number> => (taken ??= new Map(kept(TAKEN_KEY, takenOf)));

/** Notes `fired` (key, and when it fired) as taken up, forgetting the
 *  oldest past what is kept. */
const take = (fired: readonly [string, number][], now: number): void => {
  if (!fired.length) return;
  const keep = [...new Map([...takenNow(), ...fired])].filter(([, at]) => now - at <= TAKEN_KEPT_MS).slice(-TAKEN_MOST);
  taken = new Map(keep);
  deskState.set(TAKEN_KEY, keep.map(([key, at]) => ({ key, at })));
};

/** Messages heard as they were delivered, by key, and when. */
const delivered = new Map<string, number>();

/** Message `key` (`hub/agent/message`) is being delivered now: what it pops
 *  up is live, though its hub's clock says it is older, up to `LATE_MS`. */
export const heardLive = (key: string, now = Date.now()): void => {
  for (const [k, at] of delivered) if (now - at > LIVE_MS) delivered.delete(k);
  delivered.set(key, now);
};

/** How often, and how long apart, what came while Desk was away is
 *  looked at again when its hub couldn't say how it stands. */
export const AWAY_TRIES = 3;
export const AWAY_RETRY_MS = 30_000;

/** What came while Desk was away, waiting for every link to catch up, and
 *  how often its hub couldn't say how it stands. */
const awaiting = new Map<string, { r: Ringing; tries: number }>();
let awayTimer: ReturnType<typeof setTimeout> | undefined;

const store = (key: string, list: readonly unknown[]) => (list.length ? deskState.set(key, list) : deskState.remove(key));
/** Keeps what is snoozed on this computer: a trial never outlasts Desk. */
const keep = (snoozed: readonly Snoozed[]) => store(SNOOZED_KEY, snoozed.filter((s) => !s.alarm.trial));

/** What rings here, and what waits out its snooze, each part of what pops
 *  up together on its own. */
export const pending = (): Ringing[] => {
  const { ringing: all, snoozed } = useAlarms.getState();
  return [...all, ...snoozed.map((s) => s.alarm)].flatMap(partsOf);
};

/** Rings `r`, unless it already is. */
export function raise(r: Ringing): void {
  useAlarms.setState((s) => (s.ringing.some((x) => x.id === r.id) ? s : { ringing: [r, ...s.ringing] }));
}

/** The session `r` pops up as waiting on you, by its own id: a heads-up's,
 *  or the session its Needs you item is about. */
const sessionAsking = (r: Ringing): string | null => {
  if (r.place?.kind === "session") return splitKey(r.place.session).id;
  const needs = r.notice?.needs;
  return (needs && useNeedsYou.getState().items[r.notice!.hubId]?.find((x) => x.id === needs)?.session) || null;
};

/** Whether heads-up `r` gives way to `to`, a popup of the same session
 *  waiting on you: its hub's notification of it, or, `newer`, its own. */
const givesWay = (r: Ringing, to: Ringing, newer = false): boolean =>
  !!r.place && r.id !== to.id && (!!to.notice || (newer && !!to.place)) && sessionAsking(r) !== null && sessionAsking(r) === sessionAsking(to);

/** When what `r` says happened (ms). */
const saidAt = (r: Ringing): number => r.notice?.sentAt ?? r.at;

/** Pops up `coming`, newest first, in the popup that shows, if one does:
 *  that keeps its place and its look, and has sounded already. `away`, what
 *  came while Desk was away. */
const popUp = (coming: readonly Ringing[], away: boolean, now: number): void => {
  const host = useAlarms.getState().ringing.find(joins);
  if (!host) return raise(away ? together(coming, true, now, `away:${now}`) : coming.length > 1 ? together(coming, false, now) : coming[0]!);
  const shown = partsOf(host);
  const more = coming.filter((r) => !shown.some((p) => p.id === r.id));
  if (!more.length) return;
  const all = [...more, ...shown].sort((a, b) => saidAt(b) - saidAt(a));
  const joined = together(all, away && !!host.together?.away, host.at, host.id, host);
  useAlarms.setState((s) => ({ ringing: s.ringing.map((x) => (x === host ? joined : x)) }));
};

/** Pops up `r` as it comes, unless it is `quieted`: in the popup that
 *  shows, if one does. One session waiting on you pops up once: Desk's
 *  heads-up of it gives way to its hub's notification, and to its own newer
 *  one. */
export function raiseLive(r: Ringing, now = Date.now()): void {
  if (quieted(r, now) || pending().some((p) => givesWay(r, p))) return;
  takeDown((p) => givesWay(p, r, true));
  popUp([r], false, now);
}

/** Takes down each part `gone` says of what pops up: a popup left with
 *  none closes, one together keeps the rest. */
export function takeDown(gone: (r: Ringing) => boolean): void {
  const { ringing: shown, snoozed } = useAlarms.getState();
  [...shown, ...snoozed.map((s) => s.alarm)].filter((r) => !r.together && gone(r)).forEach((r) => dismiss(r.id));
  const all = useAlarms.getState().ringing;
  const next = all.flatMap((r) => {
    if (!r.together) return [r];
    const left = r.together.parts.filter((p) => !gone(p));
    if (left.length === r.together.parts.length) return [r];
    return left.length ? [together(left, r.together.away, r.at, r.id, r)] : [];
  });
  if (next.length !== all.length || next.some((r, i) => r !== all[i])) useAlarms.setState({ ringing: next });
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
  if (!quieted(due.alarm)) raise({ ...due.alarm, at: Date.now() });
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

/** Whether the item of your Needs you list `r` pops up, if any, is open,
 *  as its hub's list was last read: one the list doesn't have is open
 *  unless `listed` asks for it on a list read well. */
const stillNeeds = (r: Ringing, listed = false): boolean => {
  const needs = r.notice?.needs;
  if (!needs) return true;
  const { items, reads } = useNeedsYou.getState();
  const item = items[r.notice!.hubId]?.find((x) => x.id === needs);
  return item ? item.state === "open" : !(listed && reads[r.notice!.hubId] === null);
};

/** Whether `r` is still live at `now`: what Desk keeps of a notification
 *  pops up again only while it is. */
const live = (r: Ringing, now: number): boolean => !r.notice || now - r.notice.sentAt <= LIVE_MS;

/** Takes up what rang and was snoozed when Desk last ran: what still rang
 *  rings again, but for a notification no longer live; what fell due
 *  meanwhile rings now, and the rest when due. Keeps what rings from then
 *  on, and takes down each popup whose item was settled elsewhere. */
export function restoreAlarms(now = Date.now()): () => void {
  const snoozed = kept(SNOOZED_KEY, snoozedOf);
  useAlarms.setState((s) => ({
    ringing: [...s.ringing, ...kept(RINGING_KEY, keptRinging).filter((r) => live(r, now) && !quieted(r, now) && !s.ringing.some((x) => x.id === r.id))],
    snoozed,
    away: kept(AWAY_KEY, awayOf),
  }));
  snoozed.forEach(arm);
  const unsubscribe = useAlarms.subscribe((s, was) => {
    if (s.ringing !== was.ringing) store(RINGING_KEY, s.ringing.filter((r) => !r.trial && !r.together && !r.place));
    if (s.away !== was.away) store(AWAY_KEY, s.away);
  });
  const settled = useNeedsYou.subscribe((s, was) => {
    if (s.items === was.items) return;
    const shown = pending();
    takeDown((r) => !stillNeeds(r) || quieted(r) || shown.some((p) => givesWay(r, p)));
  });
  const quiet = () => takeDown((r) => quieted(r));
  // A session muted here, on another computer or by your boss for you.
  const muted = useDesk.subscribe((s, was) => s.sessions !== was.sessions && useAlarms.getState().ringing.length > 0 && quiet());
  const unquiet = [muted, onLevels(quiet), onWrote(quiet), useSettings.subscribe((s, was) => s.agentNotices !== was.agentNotices && quiet())];
  return () => {
    unsubscribe();
    settled();
    unquiet.forEach((stop) => stop());
    timers.forEach(clearTimeout);
    timers.clear();
  };
}

/** Takes up each of `messages`, drained from `agentId`'s conversations on
 *  hub `hubId`, once: a reminder's or job's firing of the last `LATE_MS`
 *  rings; an agent's notification nobody answered, here or elsewhere, pops
 *  up while it is live, and waits to be told with what else came while you
 *  were away when it isn't. A notification heard later than `LATE_MS` was
 *  sent while this Desk was away, which History says. */
export function alarmsFrom(hubId: string, agentId: string, messages: readonly HubMessage[], now = Date.now()): void {
  if (useDesk.getState().detached) return;
  const { roster, hubs } = useChat.getState();
  const agent = roster.find((a) => a.hubId === hubId && a.id === agentId);
  const key = agent ? agentKey(agent) : `${hubId}/${agentId}`;
  const name = agent?.name ?? agentId;
  const hub = hubShown(hubs, hubId);
  const { agentAlarms, agentNotices } = useSettings.getState();
  const seen = takenNow();
  const heard: Ringing[] = [];
  const missed: Ringing[] = [];
  const away: Away[] = [];
  const fired: [string, number][] = [];
  for (const m of messages) {
    const { alarm, notification } = m.mark ?? {};
    const id = sourceKey(hubId, agentId, m.id);
    const at = Date.parse(m.at ?? "");
    const age = now - at;
    if (notification?.id && age > LATE_MS && age <= KEPT_MS) away.push({ key: awayKey(hubId, notification.id), sentAt: at });
    if (!(alarm || notification) || seen.has(id) || !(age <= (notification ? TAKEN_KEPT_MS : LATE_MS))) continue;
    fired.push([id, at]);
    if (notification) {
      const r = notifying(agentNotices[key] ?? {}, { id, hubId, agentId, agent: name, hub, agentKey: key, messageId: m.id, notification, sentAt: at }, now);
      if (r) ((delivered.has(id) && age <= LATE_MS) || age <= LIVE_MS ? heard : missed).push(r);
    } else {
      const historyRow = alarm?.notice ? { hubId, id: alarm.notice } : undefined;
      const r = alarm && ringing(agentAlarms, { id, kind: m.mark?.delivery, agent: name, hub, agentKey: key, text: textOf(m), alarm, historyRow }, now);
      if (r?.kind === "job") onceMuteKnown(hubId, agentId, () => quieted(r) || raise(r));
      else if (r) raise(r);
    }
  }
  take(fired, now);
  if (away.length) markAway(away, now);
  if (missed.length) awayHeard(missed);
  void settleNotices(hubId, heard);
}

/** Tells what came while you were away after `ms`, unless something
 *  else is told first. */
const awayAfter = (ms: number): void => {
  clearTimeout(awayTimer);
  awayTimer = setTimeout(() => void sayAway(), ms);
};

/** `missed` waits for every link to catch up, to be told together. */
const awayHeard = (missed: readonly Ringing[]): void => {
  missed.forEach((r) => awaiting.set(r.id, { r, tries: awaiting.get(r.id)?.tries ?? 0 }));
  awayAfter(AWAY_SETTLE_MS);
};

/** Of `missed`, all from hub `hubId`, what still waits on you: unseen on
 *  its hub and, when it pops up an item of your Needs you list, still open
 *  there as the list is read now; only what is about something, an item or
 *  what its agent called important. Null when its hub can't say. */
const stillMissed = async (hubId: string, missed: readonly Ringing[]): Promise<Ringing[] | null> => {
  const hub = useChat.getState().hubs.find((h) => h.id === hubId);
  if (!hub) return [];
  const [stands] = await Promise.all([standsOn(hub, missed.map((r) => r.notice!.id)), needsMoved(hub), mutesKnown(missed.map((r) => r.notice!))]);
  return stands && missed.filter((r) => !quieted(r) && stands.get(r.notice!.id) === "unseen" && (!!r.notice!.needs || r.notice!.important) && stillNeeds(r, true));
};

/** Pops up, once, what came while you were away and still waits on you,
 *  across every hub: joined to what pops up already, if anything does.
 *  What a hub couldn't say of is looked at again a while later, a few
 *  times. */
export async function sayAway(now = Date.now()): Promise<void> {
  clearTimeout(awayTimer);
  awayTimer = undefined;
  const all = [...awaiting.values()];
  awaiting.clear();
  const hubIds = [...new Set(all.map(({ r }) => r.notice!.hubId))];
  const told = await Promise.all(
    hubIds.map(async (hubId) => {
      const theirs = all.filter(({ r }) => r.notice!.hubId === hubId);
      const still = await stillMissed(hubId, theirs.map(({ r }) => r));
      if (!still) theirs.filter(({ tries }) => tries + 1 < AWAY_TRIES).forEach(({ r, tries }) => awaiting.set(r.id, { r, tries: tries + 1 }));
      return still ?? [];
    }),
  );
  if (awaiting.size && !awayTimer) awayAfter(AWAY_RETRY_MS);
  const still = told.flat().sort((a, b) => b.notice!.sentAt - a.notice!.sentAt);
  if (!still.length) return;
  popUp(still, true, now);
}

/** Notes `away` as sent while this Desk was away, forgetting what History
 *  no longer keeps. */
const markAway = (away: readonly Away[], now: number): void =>
  useAlarms.setState((s) => {
    const fresh = away.filter((a) => !s.away.some((x) => x.key === a.key));
    return fresh.length ? { away: [...s.away, ...fresh].filter((a) => now - a.sentAt <= KEPT_MS) } : s;
  });

/** How hub `hub` says the rows `ids` of your History stand; null when it
 *  can't say. */
const standsOn = (hub: HubAccount, ids: readonly string[]): Promise<Map<string, string> | null> =>
  historyOf(hub)
    .states([...ids])
    .then(
      (notices) => new Map(notices.map((n) => [n.id, n.state])),
      (e: unknown) => (console.warn(`couldn’t read how your notifications on ${hub.label} stand:`, e), null),
    );

/** Asks hub `hubId` how the rows of your History it pops up stand, those
 *  just `heard` and those ringing or snoozed already: pops up each heard
 *  one nobody has answered or seen yet whose item still waits on you, and
 *  takes down each shown one answered, seen or deleted here or elsewhere
 *  since. Every heard one pops up when its hub can't say, so none is lost
 *  to a hub that didn't answer. */
export async function settleNotices(hubId: string, heard: readonly Ringing[] = []): Promise<void> {
  const shown = pending().filter((r) => rowOf(r)?.hubId === hubId);
  const ids = [...heard, ...shown].flatMap((r) => rowOf(r)?.id ?? []);
  if (!ids.length) return;
  const hub = useChat.getState().hubs.find((h) => h.id === hubId);
  const listed = (r: Ringing) => !r.notice?.needs || !!useNeedsYou.getState().items[hubId]?.some((x) => x.id === r.notice!.needs);
  const [stands] = hub
    ? await Promise.all([
        standsOn(hub, ids),
        // Which session an item is about, which may be off, is in its list.
        heard.every(listed) ? null : needsMoved(hub),
        mutesKnown(heard.flatMap((r) => r.notice ?? [])),
      ])
    : [null];
  const unanswered = (r: Ringing) => !stands || stands.get(rowOf(r)?.id ?? "") === "unseen";
  const answered = new Set(shown.filter((r) => !unanswered(r)));
  if (answered.size) takeDown((r) => answered.has(r));
  heard.filter((r) => unanswered(r) && stillNeeds(r)).forEach((r) => raiseLive(r));
}

/** Whether the firing `id` is ringing with a sound: its alarm says it. */
export const ringsAloud = (id: string): boolean => useAlarms.getState().ringing.some((r) => r.sound !== "silent" && partsOf(r).some((p) => p.id === id));

/** For a test: forget what rang and what is snoozed. */
export const resetAlarms = (): void => {
  timers.forEach(clearTimeout);
  timers.clear();
  taken = null;
  delivered.clear();
  awaiting.clear();
  clearTimeout(awayTimer);
  awayTimer = undefined;
  useAlarms.setState({ ringing: [], snoozed: [], away: [] });
};
