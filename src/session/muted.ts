import { useEffect, useState } from "react";
import { useChat } from "../chat/store";
import { noRoute } from "../hub/client";
import { sessionKey } from "../hub/machines";
import { hubFor, useDesk } from "../hub/store";
import type { Muted, MuteFor, Session } from "../hub/types";
import { readAllNeeds } from "../needs/store";
import { levelOf, setLevel, useLevel } from "../unread/prefs";
import type { Place } from "../unread/places";

// Whether you turned a session's notifications off, and until when. The hub
// that runs it keeps that for every computer of yours, for the session or
// its whole project, and holds back what it and its boss would send you;
// each session it lists says so (`muted`). A hub that can't keep it leaves
// it to this computer alone: On or Off, with no time (../unread/prefs.ts).

/** What a hub that keeps session mutes says it has. */
export const MUTES_FEATURE = "desk.mutes";

const placeOf = (key: string): Place => ({ kind: "session", session: key });

/** The session's mute at `now`, unless it has run out: `until` null is
 *  until you turn it back on. One kept on this computer alone has no other. */
const mutedAt = (s: Session | undefined, key: string, now: number): { until: number | null; by: Muted["by"] } | null => {
  if (levelOf(placeOf(key)) === "off") return { until: null, by: "session" };
  if (!s?.muted) return null;
  const until = s.muted.until ? Date.parse(s.muted.until) : null;
  return until !== null && until <= now ? null : { until, by: s.muted.by };
};

/** Whether the session keyed `key` is muted at `now`, and how. */
export const mutedNow = (key: string, now = Date.now()) => mutedAt(useDesk.getState().sessions[key], key, now);

/** The longest a timer runs, in ms: a later end is looked at again then. */
const TIMER_MAX = 2 ** 31 - 1;

/** `mutedNow(key)`, kept current as it is set and as it runs out. */
export const useMutedNow = (key: string) => {
  const s = useDesk((d) => d.sessions[key]);
  useLevel(placeOf(key));
  const [, again] = useState(0);
  const muted = mutedAt(s, key, Date.now());
  const until = muted?.until ?? null;
  useEffect(() => {
    if (until === null) return;
    const t = setTimeout(() => again((n) => n + 1), Math.min(Math.max(0, until - Date.now()), TIMER_MAX));
    return () => clearTimeout(t);
  });
  return muted;
};

/** Whether this computer's hub keeps session mutes. A machine's engine is
 *  this Desk's version, so it does when this one does. */
export const keepsSessionMutes = (): boolean => {
  const { hubs, hubFeatures } = useChat.getState();
  return hubs.some((h) => h.local && !!hubFeatures[h.id]?.has(MUTES_FEATURE));
};

/** Mutes each of `sessions` for `how`, or its whole `project`, or turns it
 *  back on. A hub too old to keep it has this computer keep On and Off. */
export async function muteSessions(sessions: readonly Session[], how: MuteFor, project = false): Promise<void> {
  const fail = useDesk.getState().fail;
  await Promise.all(
    sessions.map(async (s) => {
      const place = placeOf(sessionKey(s));
      const here = () => setLevel(place, how === "off" ? "mine" : "off");
      if (!keepsSessionMutes()) return here();
      try {
        await hubFor(s)?.mute(project ? { project_of: s.id } : { session: s.id }, how);
        // Its hub keeps it now: an Off this computer kept would outlast it.
        // Its project's says nothing of an Off of its own, which stays.
        if (!project) setLevel(place, "mine");
      } catch (e) {
        if (noRoute(e) && !project && (how === "off" || how === "always")) return here();
        fail(e, { what: how === "off" ? `turning ${s.name}’s notifications back on` : `turning ${s.name}’s notifications off` });
      }
    }),
  );
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** "until 14:05", "until Wed 08:30", "until you turn it back on". */
export const untilWords = (until: number | null, now = Date.now()): string => {
  if (until === null) return "until you turn it back on";
  const at = new Date(until);
  const time = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return sameDay(at, new Date(now)) ? `until ${time}` : `until ${at.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
};


/** How long after a mute runs out Needs you is read again: a hub's clock
 *  may be a little behind this one's. */
const SETTLE_MS = 2_000;

/** Reads Needs you again as each session's mute runs out: its hub left out
 *  what the session waits on until then. */
export const followSessionMutes = (): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due: number | null = null;
  const next = (): number | null => {
    const ends = Object.values(useDesk.getState().sessions).flatMap((s) => (s.muted?.until ? [Date.parse(s.muted.until)] : []));
    const ahead = ends.filter((t) => t > Date.now());
    return ahead.length ? Math.min(...ahead) : null;
  };
  const arm = () => {
    const at = next();
    if (at === due) return;
    clearTimeout(timer);
    due = at;
    if (at === null) return;
    timer = setTimeout(
      () => {
        const over = at <= Date.now();
        due = null;
        if (over) void readAllNeeds();
        arm();
      },
      Math.min(at - Date.now() + SETTLE_MS, TIMER_MAX),
    );
  };
  arm();
  const stop = useDesk.subscribe((s, was) => s.sessions !== was.sessions && arm());
  return () => {
    stop();
    clearTimeout(timer);
  };
};
