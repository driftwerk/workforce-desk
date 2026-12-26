import { create } from "zustand";
import { fromRow, hideNeeds, listNeedsAgain, setNeedsAside, showNeeds, type Refused } from "../floor/aside";
import type { FloorNeed } from "../floor/merge";
import { sessionKeyOfItem } from "../floor/needs";
import { ask as readFloor } from "../floor/store";
import { hubFor, useDesk } from "../hub/store";
import type { Session } from "../hub/types";
import { dismissQuestions } from "../line/LinePanel";
import { plainError } from "../ui/plainError";
import type { NeedAct, Snooze } from "./api";
import { asideShown, heldKeyOf, type Shown } from "./list";
import { canSetAside, canSnooze } from "./page";
import { answersFor, askedIn } from "./waiting";
import { actOnNeed, UNDO_MS, useNeedsYou, type Held } from "./store";

// What is done to many of Needs you's rows at once, from its page: set
// aside as not needed, or snoozed; said once, with one Undo for all of it.
// A session is told what was set aside of its own only once Undo is gone,
// so Undo takes back all it says it does.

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

const without = (record: Record<string, true>, keys: ReadonlySet<string>): Record<string, true> =>
  Object.fromEntries(Object.entries(record).filter(([k]) => !keys.has(k)));

const refusedOf = (count: number, what: string, why: string | undefined): string | null =>
  count && why ? `${count} ${count === 1 ? "wasn’t" : "weren’t"} ${what}: ${why}` : null;

/** Why the first of those that failed did, in words. */
const whyOf = (failed: readonly Failed<unknown>[], refused: readonly Refused[] = []): string | undefined => (failed[0] ? plainError(failed[0].why) : refused[0]?.why);

/** Those taken back while Undo was offered, whose sessions are never told. */
const takenBack = new WeakSet<Bulk>();

/** Tells the sessions of `bulk` what was set aside of their own; what
 *  couldn't be told waits on you again, and is said. */
const tellAll = async (bulk: Bulk): Promise<void> => {
  const failed = await inTurns(bulk.tells, ({ tell }) => tell());
  const untold = new Set(failed.map((f) => f.of));
  readFloor([...new Set(bulk.tells.filter((t) => !untold.has(t)).map((t) => t.need.hubId))]);
  if (!failed.length) return;
  void listNeedsAgain(failed.map((f) => f.of.need));
  offer({ said: "Not every session could be told", items: [], back: bulk.back, needs: [], tells: [], refused: refusedOf(failed.length, "told", whyOf(failed)) });
};

/** Offers `bulk`, with Undo, for `UNDO_MS`; then tells its sessions, unless
 *  it was taken back. */
const offer = (bulk: Bulk): void => {
  useBulk.setState({ last: bulk });
  setTimeout(() => {
    useBulk.setState((s) => (s.last === bulk ? { last: null } : s));
    if (bulk.tells.length && !takenBack.has(bulk)) void tellAll(bulk);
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
  useNeedsYou.setState((s) => ({ settling: { ...s.settling, ...Object.fromEntries([...keys].map((k) => [k, true as const])) } }));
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
  useNeedsYou.setState((s) => ({ settling: without(s.settling, keys) }));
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

/** Sets those of `rows` that may be set aside as not needed: the rest are
 *  left as they are. */
export const setAsideAll = (rows: readonly Shown[]): Promise<Refused[]> => {
  const picked = rows.filter(canSetAside);
  const sessions = useDesk.getState().sessions;
  const needs = picked.flatMap((s) => (s.need ? [{ need: s.need, how: asideOf(s.need, sessions) }] : []));
  const tells = needs.flatMap(({ need, how }): Tell[] =>
    !how
      ? []
      : [{ need, tell: "line" in how ? () => dismissQuestions([how.line], need.machine) : () => hubFor(how.asked)?.dismissAsked(how.asked.id) ?? Promise.resolve() }],
  );
  const aside = needs.map((n) => n.need);
  return actOnAll(picked, { act: "dismiss" }, { act: "undo" }, { aside, tells }, (n) => `${n} set aside as not needed`);
};

/** `need` as Needs you's `rows` list it, whose copy on the list goes with
 *  it, even where that copy is what is listed. */
const rowOf = (need: FloorNeed, rows: readonly Shown[]): Shown =>
  rows.find((s) => s.need?.key === need.key) ?? {
    ...asideShown(need),
    key: need.key,
    item: rows.find((s) => !s.need && s.hubId === need.hubId && answersFor(s.item!, need))?.item ?? null,
  };

/** Sets `need` aside as not needed from its own row elsewhere, given what
 *  Needs you lists. */
export const notNeeded = (need: FloorNeed, rows: readonly Shown[]): void => fromRow(() => setAsideAll([rowOf(need, rows)]))(need);

/** Snoozes those of `rows` that may be snoozed until `until`. */
export const snoozeAll = (rows: readonly Shown[], until: Snooze): Promise<Refused[]> =>
  actOnAll(rows.filter(canSnooze), { act: "snooze", until }, { act: "wake" }, {}, (n) => `${n} snoozed`);

/** Takes back what was just done to many at once: its sessions are never
 *  told. */
export const undoBulk = async (): Promise<void> => {
  const last = useBulk.getState().last;
  if (!last) return;
  takenBack.add(last);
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
