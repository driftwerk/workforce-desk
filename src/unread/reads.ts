import { create } from "zustand";
import { readConversation } from "../chat/history";
import { useChat } from "../chat/store";
import { splitKey as splitChatKey, threadChannel, threadKey } from "../chat/thread";
import { DESK_DM, type HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { hubOf as engineOf, useDesk } from "../hub/store";
import { keyOf, LOCAL, splitKey, type MachineId } from "../hub/machines";
import type { ReadPoint, ReadRow, RoomMessage } from "../hub/types";
import { putConversationRead } from "../hubs/surface";
import { useOverview } from "../overview/store";
import { deskState } from "../restore/boot";
import { instant, justBefore } from "../rooms/time";
import { parsePlace, placeKey, type Place } from "./places";
import { hold } from "./watching";
import type { ConversationUnread } from "../hubs/surface";

// Read points: this computer's hub's (rooms, threads, sessions, Activity,
// the brief, the update) and each agent hub's DM and DM thread points, as
// last heard. A
// write goes to the hub that owns the place, which merges it forward-only;
// while that hub is away it waits under `unread.pending.<hub>`, and is sent
// as an advance once the hub is back, where order doesn't matter.

interface ReadsState {
  /** This computer's hub's points, by place key. */
  local: Record<string, ReadPoint>;
  /** DM points on the agents' hubs, by agent key (`hub/agent`), and their
   *  threads' by thread key (`hub/agent#anchor`). */
  dms: Record<string, ReadPoint>;
  /** This computer's hub's points have been read. */
  loaded: boolean;
}

export const useReads = create<ReadsState>(() => ({ local: {}, dms: {}, loaded: false }));

/** Whether point `a` is after point `b` (any point is after none). */
export const laterPoint = (a: ReadPoint, b: ReadPoint | null | undefined): boolean => !b || instant(a.at) > instant(b.at);

/** The point message `m` is read through, only when it's later than `point`:
 *  a point never moves back. */
export const advanced = (point: ReadPoint | null | undefined, m: Pick<RoomMessage, "id" | "createdAt">): ReadPoint | null => {
  const next = { at: m.createdAt, message: m.id };
  return laterPoint(next, point) ? next : null;
};

/** The point that leaves `m` and what follows it unread: the message
 *  before it in its place, else a moment before it. */
export const unreadFrom = (m: Pick<RoomMessage, "createdAt">, before: Pick<RoomMessage, "id" | "createdAt"> | null): ReadPoint =>
  before ? { at: before.createdAt, message: before.id } : { at: justBefore(m.createdAt), message: null };

/** A place's point as it counts: never before Desk began keeping them. */
export const effective = (point: ReadPoint | null | undefined, floor: string | null | undefined): ReadPoint | null => {
  if (!floor) return point ?? null;
  const start = { at: floor, message: null };
  return !point || laterPoint(start, point) ? start : point;
};

/** Where an agent's hub keeps `place`'s point: its hub and agent, its
 *  channel there, and its key in `dms`; null for a place this computer's
 *  hub keeps. */
export const onAgentHub = (place: Place): { hub: string; agent: string; channel: string; key: string } | null => {
  if (place.kind !== "dm" && place.kind !== "dm-thread") return null;
  const dm = `${place.hub}/${place.agent}`;
  return place.kind === "dm"
    ? { hub: place.hub, agent: place.agent, channel: DESK_DM, key: dm }
    : { hub: place.hub, agent: place.agent, channel: threadChannel(place.anchor), key: threadKey(dm, place.anchor) };
};

const localHub = (): HubAccount | undefined => useChat.getState().hubs.find((h) => h.local);
const hubOf = (place: Place): HubAccount | undefined => {
  const there = onAgentHub(place);
  return there ? useChat.getState().hubs.find((h) => h.id === there.hub) : localHub();
};

const pendingKey = (hubId: string) => `unread.pending.${hubId}`;

interface Pending {
  place: Place;
  point: ReadPoint;
  /** Absent in what was kept before Mark unread waited too: an advance. */
  mark?: "advance" | "set";
}

const pendingOf = (hubId: string): Pending[] => {
  const v = deskState.get(pendingKey(hubId));
  return Array.isArray(v) ? (v as Pending[]) : [];
};

/** A write that couldn't reach its hub, kept to send once it's back; one
 *  the hub refused, has no route for, or keeps no points for (503) isn't. */
const keep = (hubId: string, w: Pending, e: unknown) => {
  if (e instanceof HubError && ((e.status >= 400 && e.status < 500) || e.status === 503)) return;
  deskState.set(pendingKey(hubId), [...pendingOf(hubId).filter((p) => placeKey(p.place) !== placeKey(w.place)), w]);
};

/** Points the local hub says moved, in this window or another. */
export const heard = (rows: readonly ReadRow[]): void =>
  useReads.setState((s) => ({ local: { ...s.local, ...Object.fromEntries(rows.map((r) => [r.place, { at: r.at, message: r.message }])) } }));

/** A machine's session's place as Desk keys it (`session:<machine>/<id>`),
 *  from its engine's (`session:<id>`); null for any other place, which on a
 *  machine counts for nothing here. */
const machinePlace = (machine: MachineId, place: string): string | null =>
  place.startsWith("session:") ? `session:${keyOf(machine, place.slice("session:".length))}` : null;

/** Points machine `machine`'s engine says moved (or holds): its sessions'. */
export const heardOn = (machine: MachineId, rows: readonly ReadRow[]): void => {
  if (machine === LOCAL) return heard(rows);
  const mine = rows.flatMap((r) => {
    const place = machinePlace(machine, r.place);
    return place ? [[place, { at: r.at, message: r.message }] as const] : [];
  });
  if (mine.length) useReads.setState((s) => ({ local: { ...s.local, ...Object.fromEntries(mine) } }));
};

/** The machine a session place is on, and its place there; null for a
 *  place of this computer's. */
const onMachine = (place: Place): { machine: MachineId; key: string } | null => {
  if (place.kind !== "session") return null;
  const { machine, id } = splitKey(place.session);
  return machine === LOCAL ? null : { machine, key: `session:${id}` };
};

/** Whether place key `k` is a machine's session's, kept here under its key. */
const onAMachine = (k: string): boolean => k.startsWith("session:") && splitKey(k.slice("session:".length)).machine !== LOCAL;

/** Every point this computer's hub keeps, read afresh; the machines'
 *  sessions' points, which their own engines keep, stay as they were. */
export const loadLocal = (rows: readonly ReadRow[]): void =>
  useReads.setState((s) => ({
    local: {
      ...Object.fromEntries(Object.entries(s.local).filter(([k]) => onAMachine(k))),
      ...Object.fromEntries(rows.map((r) => [r.place, { at: r.at, message: r.message }])),
    },
    loaded: true,
  }));

/** Called after a DM point is written: its hub's counts are read again. */
let dmWritten: (hub: HubAccount) => void = () => {};
export const onDmWritten = (f: (hub: HubAccount) => void): void => void (dmWritten = f);

/** A point's current value, as heard. */
export const pointOf = (place: Place): ReadPoint | undefined => {
  const s = useReads.getState();
  const there = onAgentHub(place);
  return there ? s.dms[there.key] : s.local[placeKey(place)];
};

// A DM's point moved here is kept here too, until its hub says it has it:
// a listing that left before the write landed, a hub that refused it or
// couldn't keep it (a 503), and a restart meanwhile all leave the DM read
// as you read it, not as the hub last said.

/** DM points moved here that their hubs haven't said they have, by agent
 *  key (a thread's by its key), with how they were moved. A hub lists no
 *  thread's point, so a thread's is kept until its time is up. */
const KEPT_DMS = "unread.dms.kept";

interface KeptDm {
  point: ReadPoint;
  mark: "advance" | "set";
  /** When this Desk moved it (ms). */
  since: number;
  /** When its hub took the write (ms), if it has. */
  landed?: number;
}

/** How long a point is kept at most: a hub that never takes it (a DM gone,
 *  a hub that refuses) doesn't keep it for good. */
export const KEPT_DM_MS = 14 * 24 * 60 * 60 * 1000;
/** How long after its hub took a point a listing that says otherwise is
 *  believed: before that it may have left before the write landed. */
export const LANDED_GRACE_MS = 30_000;

/** The kept points that are whole; anything else kept is let go. */
const keptDms = (): Record<string, KeptDm> => {
  const v = deskState.get(KEPT_DMS);
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const now = Date.now();
  const out: Record<string, KeptDm> = {};
  for (const [key, k] of Object.entries(v as Record<string, Partial<KeptDm> | null>)) {
    const p = k?.point;
    const whole =
      !!k &&
      (k.mark === "advance" || k.mark === "set") &&
      !!p &&
      typeof p.at === "string" &&
      instant(p.at) > 0n &&
      (p.message === null || typeof p.message === "string") &&
      typeof k.since === "number" &&
      now - k.since < KEPT_DM_MS;
    if (whole) out[key] = k as KeptDm;
  }
  return out;
};

const keepDm = (key: string, kept: KeptDm | null): void => {
  const { [key]: _was, ...rest } = keptDms();
  deskState.set(KEPT_DMS, kept ? { ...rest, [key]: kept } : rest);
};

/** The DM points to show from what `hub` says it holds (`said`, by agent
 *  key): the hub's, but where this Desk moved one the hub hasn't caught up
 *  with, this Desk's. One the hub now holds, or has moved past (read on
 *  another Desk of yours), it no longer keeps. */
export function dmPointsFrom(hubId: string, said: Readonly<Record<string, ReadPoint>>): Record<string, ReadPoint> {
  const kept = keptDms();
  const out: Record<string, ReadPoint> = { ...said };
  for (const [key, k] of Object.entries(kept)) {
    if (!key.startsWith(`${hubId}/`) || splitChatKey(key).parent !== undefined) continue;
    const theirs = said[key];
    const caught = theirs && (k.mark === "advance" ? !laterPoint(k.point, theirs) : instant(theirs.at) === instant(k.point.at));
    // The hub took it and has said something else since: read or marked on
    // another Desk of yours, which is the hub's to say.
    const moved = k.landed !== undefined && Date.now() - k.landed > LANDED_GRACE_MS;
    if (caught || moved) keepDm(key, null);
    else out[key] = k.point;
  }
  return out;
}

/** The DM points this Desk keeps, shown as they were before a restart. */
export const restoreKeptDms = (): void => {
  const kept = keptDms();
  if (Object.keys(kept).length)
    useReads.setState((s) => ({ dms: { ...s.dms, ...Object.fromEntries(Object.entries(kept).map(([key, k]) => [key, k.point])) } }));
};

const shown = (place: Place, point: ReadPoint, mark: "advance" | "set" = "advance") => {
  const there = onAgentHub(place);
  if (there) keepDm(there.key, { point, mark, since: Date.now() });
  useReads.setState((s) => (there ? { dms: { ...s.dms, [there.key]: point } } : { local: { ...s.local, [placeKey(place)]: point } }));
};

/** Its hub took `point` for `place`, a DM or a thread of one, if that is
 *  still the one kept. */
function landed(place: Place, point: ReadPoint): void {
  const key = onAgentHub(place)?.key;
  if (!key) return;
  const k = keptDms()[key];
  if (k && k.point.at === point.at && k.point.message === point.message) deskState.set(KEPT_DMS, { ...keptDms(), [key]: { ...k, landed: Date.now() } });
}

/** Writes `point` for `place` on its hub, as `mark`: a machine's session's
 *  on that machine's engine (one that can't be reached keeps it shown here
 *  until its engine says otherwise). */
async function write(place: Place, point: ReadPoint, mark: "advance" | "set"): Promise<void> {
  const there = onMachine(place);
  if (there) {
    const engine = engineOf(there.machine);
    if (engine) await engine.putReads([{ place: there.key, point, mark }]).then((rows) => heardOn(there.machine, rows), () => undefined);
    return;
  }
  const hub = hubOf(place);
  if (!hub) return;
  // A hub whose link said what it offers, without DM read points, takes
  // none; one not heard from here (a detached window has no links) is asked.
  const offers = useChat.getState().hubFeatures[hub.id];
  const agentHub = onAgentHub(place);
  if (agentHub && offers && !offers.has("desk.reads")) return;
  try {
    if (agentHub) {
      await putConversationRead(hub, agentHub.agent, { channel: agentHub.channel, at: point.at, message: point.message, mark });
      landed(place, point);
      dmWritten(hub);
    } else {
      const desk = useDesk.getState().hub;
      if (!desk) throw new Error("Desk isn’t connected to its hub.");
      heard(await desk.putReads([{ place: placeKey(place), point, mark }]));
    }
  } catch (e) {
    keep(hub.id, { place, point, mark }, e);
  }
}

/** `place` was read through `point`; nothing happens unless that is later
 *  than its point now. */
export const advance = (place: Place, point: ReadPoint): Promise<void> => {
  if (!laterPoint(point, pointOf(place))) return Promise.resolve();
  shown(place, point);
  return Promise.all([write(place, point, "advance"), checkInRead(place, point)]).then(() => undefined);
};

// The overseer's check-in is one thing in two places: the brief (the
// Floor's "Desk report") and its answer in the overseer's DM. The check-in
// is kept as its turn begins and the answer lands in the DM after, so the
// DM read through the brief's time has read it, and the brief read has
// read the first answer after that time in the DM.

/** The brief as a check-in: its time, and the overseer's DM it was said in. */
export const checkInOf = (): { at: string; dm: Extract<Place, { kind: "dm" }> } | null => {
  const brief = useOverview.getState().overview?.brief;
  const hub = localHub();
  return brief?.at && brief.by.id && hub ? { at: brief.at, dm: { kind: "dm", hub: hub.id, agent: brief.by.id } } : null;
};

/** Messages read back for the check-in's answer: enough for a check-in's
 *  turn and what followed it. */
export const CHECK_IN_PAGE = 20;

/** The overseer's DM read through `point` has read every brief kept
 *  before it: the brief is read through that time too. Its hub saying so
 *  (a read on another Desk) counts as much as a read here. */
export const checkInDmRead = (place: Place, point: ReadPoint): Promise<void> => {
  const c = checkInOf();
  const overseers = !!c && place.kind === "dm" && place.hub === c.dm.hub && place.agent === c.dm.agent;
  return c && overseers && instant(point.at) >= instant(c.at) ? advance({ kind: "brief" }, { at: point.at, message: null }) : Promise.resolve();
};

/** What reading `place` through `point` reads of the check-in elsewhere. */
async function checkInRead(place: Place, point: ReadPoint): Promise<void> {
  const c = checkInOf();
  if (!c || instant(point.at) < instant(c.at)) return;
  if (place.kind === "dm") return checkInDmRead(place, point);
  if (place.kind !== "brief") return;
  const hub = localHub();
  const page = hub && (await readConversation(hub, c.dm.agent, { limit: CHECK_IN_PAGE }).catch(() => null));
  if (!page) return;
  const after = (m: { at?: string }) => !!m.at && instant(m.at) >= instant(c.at);
  // Only a page that reaches back before the check-in says which answer is its.
  if (page.more && page.messages.every(after)) return;
  const answer = page.messages.find((m) => m.from !== "user" && after(m));
  if (answer?.at) await advance(c.dm, { at: answer.at, message: answer.id });
}

/** `place` is unread again from just after `point`: on screen here, it
 *  stays so until it's shown again or you click, focus or type in it. */
export const markUnread = (place: Place, point: ReadPoint): Promise<void> => {
  hold(place);
  shown(place, point, "set");
  return write(place, point, "set");
};

/** A room's main timeline and every thread of it read through their newest. */
export const markRoomRead = async (room: string): Promise<void> => {
  const desk = useDesk.getState().hub;
  if (desk) heard(await desk.markAllRead({ room }));
};

/** Sends what waited for `hubId` while it was away: the last write to
 *  each place, so a Mark unread made meanwhile still moves it back. */
export async function flushPending(hubId: string): Promise<void> {
  const waiting = pendingOf(hubId);
  if (!waiting.length) return;
  deskState.remove(pendingKey(hubId));
  for (const w of waiting) await write(w.place, w.point, w.mark ?? "advance");
}

/** Everything read: this computer's places in one call to its hub, and each
 *  DM with something unread through its newest message. Answers how to put
 *  each point back as it was (Undo). */
export async function markEverythingRead(dms: Readonly<Record<string, ConversationUnread>>, floor: string | null): Promise<() => Promise<void>> {
  const before = useReads.getState();
  const desk = useDesk.getState().hub;
  const moved = desk ? await desk.markAllRead("everything") : [];
  heard(moved);
  // Each machine's sessions too, on its own engine: those connected, all at
  // once (one that can't be reached keeps its counts until it answers).
  const machines = Object.entries(useDesk.getState().engines).filter(([machine, engine]) => machine !== LOCAL && engine.connected);
  const read = await Promise.all(machines.map(([machine, engine]) => engine.hub.markAllRead("everything").then((rows) => [machine, rows] as const, () => [machine, [] as ReadRow[]] as const)));
  for (const [machine, theirs] of read) {
    heardOn(machine, theirs);
    for (const r of theirs) {
      const place = machinePlace(machine, r.place);
      if (place) moved.push({ ...r, place });
    }
  }
  const dmMoved: [Place, ReadPoint | undefined][] = [];
  for (const [key, u] of Object.entries(dms)) {
    if (!u.count || !u.last) continue;
    const [hub = "", ...rest] = key.split("/");
    const place: Place = { kind: "dm", hub, agent: rest.join("/") };
    dmMoved.push([place, before.dms[key]]);
    await advance(place, { at: u.last.at, message: u.last.message_id });
  }
  return async () => {
    for (const r of moved) {
      const place = parsePlace(r.place);
      const was = before.local[r.place] ?? (floor ? { at: floor, message: null } : undefined);
      if (place && was) await markUnread(place, was);
    }
    for (const [place, was] of dmMoved) if (was) await markUnread(place, was);
  };
}
