import { create } from "zustand";
import { fromRow, hideNeeds, isAside, isRead, listNeedsAgain, needTold, setNeedsAside, showNeeds, surelyListAgain, type Refused } from "../floor/aside";
import type { FloorNeed } from "../floor/merge";
import { sessionKeyOfItem } from "../floor/needs";
import { ask as readFloor, useFloor } from "../floor/store";
import { HubError } from "../hub/client";
import { hubFor, useDesk } from "../hub/store";
import type { Session } from "../hub/types";
import { dismissQuestions } from "../line/LinePanel";
import { plainError } from "../ui/plainError";
import type { NeedAct, Snooze } from "./api";
import { asideShown, heldKeyOf, needOf, type Shown } from "./list";
import { canSetAside, canSnooze } from "./page";
import { askedIn, waits } from "./waiting";
import { actOnNeed, UNDO_MS, useNeedsYou, type Held } from "./store";

// What is done to many of Needs you's rows at once, from its page: set
// aside as not needed, or snoozed; said once, with one Undo for all of it.
// A session is told what was set aside of its own only once Undo is gone,
// so Undo takes back all it says it does. One row's Dismiss tells it at once.

/** Telling a session what of its own was set aside, and the floor's need
 *  that tells it of. */
interface Tell {
  need: FloorNeed;
  tell: () => Promise<unknown>;
}

/** What was just done to many at once: what to say, what takes it back,
 *  and why some of it wasn't taken. */
export interface Bulk {
  said: string;
  /** The items it settled that can be taken back, as they were after. */
  items: Held[];
  /** What takes each of `items` back. */
  back: NeedAct;
  /** The floor's needs it set aside. */
  needs: FloorNeed[];
  /** What tells sessions, once Undo is gone, what of `needs` was theirs. */
  tells: Tell[];
  refused: string | null;
}

export const useBulk = create<{ last: Bulk | null }>(() => ({ last: null }));

/** How many of a hub's items are acted on at once. */
const AT_ONCE = 6;

/** One that failed, and what it threw. */
interface Failed<T> {
  of: T;
  why: unknown;
}

/** `each` of `all`, `AT_ONCE` at a time: those that failed. */
const inTurns = async <T>(all: readonly T[], each: (t: T) => Promise<unknown>): Promise<Failed<T>[]> => {
  const failed: Failed<T>[] = [];
  for (let i = 0; i < all.length; i += AT_ONCE) {
    const turn = all.slice(i, i + AT_ONCE);
    const got = await Promise.allSettled(turn.map(each));
    got.forEach((g, j) => g.status === "rejected" && failed.push({ of: turn[j]!, why: g.reason }));
  }
  return failed;
};

const without = <V>(record: Record<string, V>, keys: ReadonlySet<string>): Record<string, V> =>
  Object.fromEntries(Object.entries(record).filter(([k]) => !keys.has(k)));

/** The items at `keys` are being settled: their rows leave until `settled`. */
const settle = (keys: ReadonlySet<string>): void =>
  useNeedsYou.setState((s) => ({ settling: { ...s.settling, ...Object.fromEntries([...keys].map((k) => [k, true as const])) } }));

const settled = (keys: ReadonlySet<string>): void => useNeedsYou.setState((s) => ({ settling: without(s.settling, keys) }));

const refusedOf = (count: number, what: string, why: string | undefined): string | null =>
  count && why ? `${count} ${count === 1 ? "wasn’t" : "weren’t"} ${what}: ${why}` : null;

/** Why the first of those that failed did, in words. */
const whyOf = (failed: readonly Failed<unknown>[], refused: readonly Refused[] = []): string | undefined => (failed[0] ? plainError(failed[0].why) : refused[0]?.why);

/** What was done whose sessions are to be told once its Undo is gone. */
const toTell = new Set<Bulk>();

/** `tell`, taken as done where nothing waited on it any more: the hub had
 *  dismissed it with its copy, or it was answered meanwhile. */
const told = (tell: Tell["tell"]): Promise<unknown> =>
  tell().catch((e: unknown) => {
    if (!(e instanceof HubError && e.status === 409)) throw e;
  });

/** Tells the sessions of `bulk` what is still aside of their own, as their
 *  hubs' floors say now: what was listed again since, anywhere, or asks
 *  something else is let be. What couldn't be told waits on you again, and is
 *  said. */
const tellAll = async (bulk: Bulk): Promise<void> => {
  const { load } = useFloor.getState();
  const hubIds = [...new Set(bulk.tells.map((t) => t.need.hubId))];
  await Promise.all(hubIds.map(load));
  const failed = await inTurns(bulk.tells, async ({ need, tell }) => {
    if (!isRead(useFloor.getState().hubs[need.hubId])) throw new Error("Its workspace couldn’t be reached.");
    if (isAside(need)) await told(tell);
  });
  readFloor(hubIds);
  if (!failed.length) return;
  void surelyListAgain(failed.map((f) => f.of.need));
  offer({ said: "Not every session could be told", items: [], back: bulk.back, needs: [], tells: [], refused: refusedOf(failed.length, "told", whyOf(failed)) });
};

/** Desk, or this window of it, is going: the sessions whose Undo is still
 *  offered are told now. */
const tellOnLeave = (): void => {
  const { moving } = useFloor.getState();
  const tells = [...toTell].flatMap((b) => b.tells).filter(({ need }) => isAside(need) || moving[need.key] === "aside");
  toTell.clear();
  tells.forEach(({ tell }) => void told(tell).catch((e: unknown) => console.warn("couldn’t tell a session as Desk left:", e)));
};

/** Offers `bulk`, with Undo, for `UNDO_MS`; then tells its sessions, unless
 *  it was taken back. */
const offer = (bulk: Bulk): void => {
  useBulk.setState({ last: bulk });
  if (bulk.tells.length) {
    toTell.add(bulk);
    window.addEventListener("pagehide", tellOnLeave);
  }
  setTimeout(() => {
    useBulk.setState((s) => (s.last === bulk ? { last: null } : s));
    if (toTell.delete(bulk)) void tellAll(bulk);
  }, UNDO_MS);
};

/** Does `act` with each of `rows`' items, and sets their floor needs
 *  `aside`, `tells` telling the sessions theirs were: each row leaves at
 *  once, its hub's floor is read once after, and what was done is said
 *  once. A row whose item or need wasn't taken comes back, and is among
 *  those refused. */
const actOnAll = async (
  rows: readonly Shown[],
  act: NeedAct,
  back: NeedAct,
  { aside = [], tells = [] }: { aside?: FloorNeed[]; tells?: Tell[] },
  said: (n: number) => string,
): Promise<Refused[]> => {
  const held = rows.flatMap((s) => (s.item ? [{ hubId: s.hubId, item: s.item, key: s.key, need: s.need }] : []));
  const keys = new Set(held.map((h) => heldKeyOf(h.hubId, h.item.id)));
  settle(keys);
  hideNeeds(aside);
  const done: Held[] = [];
  const failed = await inTurns(held, async ({ hubId, item }) => {
    await actOnNeed(hubId, item.id, item.revision ? { ...act, revision: item.revision } : act);
    const now = useNeedsYou.getState().items[hubId]?.find((x) => x.id === item.id);
    if (now && (back.act !== "undo" || now.undo)) done.push({ hubId, need: now });
  });
  const returned = new Set(failed.map((f) => f.of.key));
  showNeeds(failed.flatMap((f) => f.of.need ?? []));
  const refused = await setNeedsAside(aside.filter((n) => !returned.has(n.key)));
  refused.forEach((r) => returned.add(r.need.key));
  const went = held.flatMap(({ hubId, item, need }) => (need && aside.includes(need) && !returned.has(need.key) ? [[heldKeyOf(hubId, item.id), need] as const] : []));
  useNeedsYou.setState((s) => ({ asideWith: { ...s.asideWith, ...Object.fromEntries(went) } }));
  settled(keys);
  readFloor([...new Set(rows.map((s) => s.hubId))]);
  const taken = rows.length - returned.size;
  const final = held.length - failed.length - done.length;
  offer({
    said: taken ? `${said(taken)}${final ? `, ${final} of them for good` : ""}` : "None of it was taken",
    items: done,
    back,
    needs: aside.filter((n) => !returned.has(n.key)),
    tells: tells.filter((t) => !returned.has(t.need.key)),
    refused: refusedOf(returned.size, "taken", whyOf(failed, refused)),
  });
  return [...refused, ...failed.flatMap(({ of, why }) => (of.need ? [{ need: of.need, why: plainError(why) }] : []))];
};

/** How a floor need is set aside: a question on a session's line is
 *  dismissed on it, and a session whose turn ended asking is told, as their
 *  rows' own Dismiss does; anything else is set aside. */
const asideOf = (need: FloorNeed, sessions: Readonly<Record<string, Session>>): ReturnType<typeof askedIn> => {
  const key = sessionKeyOfItem(need);
  return key ? askedIn(need, sessions[key]) : null;
};

/** What tells the session `need` is from that it is dismissed, when it is its
 *  own to be told. */
const tellOf = (need: FloorNeed): Tell["tell"] | null => {
  const how = asideOf(need, useDesk.getState().sessions);
  if (!how) return null;
  if ("line" in how) return () => dismissQuestions([how.line], need.machine);
  return async () => {
    const hub = hubFor(how.asked);
    if (!hub) throw new Error("Desk isn’t connected to its computer just now.");
    await hub.dismissAsked(how.asked.id, need.id);
  };
};

/** `s` as the row of the need it settles, a copy listed in its place too. */
const asNeed = (s: Shown): Shown => {
  const need = needOf(s);
  return need ? { ...s, need, key: need.key } : s;
};

/** Sets those of `rows` that may be set aside as not needed: the rest are
 *  left as they are. */
export const setAsideAll = (rows: readonly Shown[]): Promise<Refused[]> => {
  const picked = rows.filter(canSetAside).map(asNeed);
  const aside = picked.flatMap((s) => s.need ?? []);
  const tells = aside.flatMap((need): Tell[] => {
    const tell = tellOf(need);
    return tell ? [{ need, tell }] : [];
  });
  return actOnAll(picked, { act: "dismiss" }, { act: "undo" }, { aside, tells }, (n) => `${n} set aside as not needed`);
};

/** Leaves `need` unanswered, now: its session is told where it is its own,
 *  else it is set aside. */
const leaveNeed = async (need: FloorNeed): Promise<Refused[]> => {
  const tell = tellOf(need);
  if (!tell) return setNeedsAside([need]);
  hideNeeds([need]);
  try {
    await told(tell);
    needTold(need);
    return [];
  } catch (e) {
    showNeeds([need]);
    return [{ need, why: plainError(e) }];
  }
};

/** Leaves `need` unanswered with item `id` of `hubId`'s list, dismissed on its
 *  own page: that item's Undo lists `need` again. */
export const leaveWith = async (hubId: string, id: string, need: FloorNeed): Promise<Refused[]> => {
  const refused = await leaveNeed(need);
  if (!refused.length) useNeedsYou.setState((s) => ({ asideWith: { ...s.asideWith, [heldKeyOf(hubId, id)]: need } }));
  return refused;
};

/** Lists again what was set aside with item `id` of `hubId`'s list. */
export const listWith = async (hubId: string, id: string): Promise<Refused[]> => {
  const key = heldKeyOf(hubId, id);
  const need = useNeedsYou.getState().asideWith[key];
  if (!need) return [];
  useNeedsYou.setState((s) => ({ asideWith: without(s.asideWith, new Set([key])) }));
  return listNeedsAgain([need]);
};

/** Dismisses the session's own question of `row`, now, its copy on the list
 *  first: the row leaves at once. */
const dismissRow = async ({ hubId, item }: Shown, need: FloorNeed): Promise<Refused[]> => {
  if (!item) return leaveNeed(need);
  const key = new Set([heldKeyOf(hubId, item.id)]);
  settle(key);
  hideNeeds([need]);
  try {
    await actOnNeed(hubId, item.id, { act: "dismiss", ...(item.revision ? { revision: item.revision } : {}) });
  } catch (e) {
    const now = useNeedsYou.getState().items[hubId]?.find((x) => x.id === item.id);
    if (now && waits(now)) {
      showNeeds([need]);
      return [{ need, why: plainError(e) }];
    }
  } finally {
    settled(key);
  }
  return leaveNeed(need);
};

/** Takes `row` of Needs you off the lists, from its own button: what a session
 *  asked is dismissed at once, and the rest set aside, with Undo. */
export const dropRow = (row: Shown): void => {
  const need = needOf(row);
  if (need && tellOf(need)) fromRow(() => dismissRow(row, need))(need);
  else void setAsideAll([row]);
};

/** Takes `need` off the lists from its own row elsewhere, which says why it
 *  wasn't taken; its copy among Needs you's `rows` goes with it. */
export const dropNeed = (need: FloorNeed, rows: readonly Shown[]): void => {
  const row = asNeed(rows.find((s) => needOf(s)?.key === need.key) ?? { ...asideShown(need), key: need.key });
  if (tellOf(need)) dropRow(row);
  else fromRow(() => setAsideAll([row]))(need);
};

/** Snoozes those of `rows` that may be snoozed until `until`. */
export const snoozeAll = (rows: readonly Shown[], until: Snooze): Promise<Refused[]> =>
  actOnAll(rows.filter(canSnooze), { act: "snooze", until }, { act: "wake" }, {}, (n) => `${n} snoozed`);

/** Takes back what was just done to many at once: its sessions are never
 *  told. */
export const undoBulk = async (): Promise<void> => {
  const last = useBulk.getState().last;
  if (!last) return;
  toTell.delete(last);
  useBulk.setState({ last: null });
  const refused = await listNeedsAgain(last.needs);
  const failed = await inTurns(last.items, ({ hubId, need }) => actOnNeed(hubId, need.id, last.back));
  readFloor([...new Set(last.items.map((h) => h.hubId))]);
  const left = failed.length + refused.length;
  if (left)
    offer({
      ...last,
      said: "Not all of it could be taken back",
      items: failed.map((f) => f.of),
      needs: refused.map((r) => r.need),
      tells: [],
      refused: refusedOf(left, "taken back", whyOf(failed, refused)),
    });
};
