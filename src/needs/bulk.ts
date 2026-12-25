import { create } from "zustand";
import type { FloorNeed } from "../floor/merge";
import { isLineNeed } from "../floor/NeedRow";
import { sessionKeyOfItem } from "../floor/needs";
import { ask as readFloor } from "../floor/store";
import { hubFor, useDesk } from "../hub/store";
import type { Session } from "../hub/types";
import { dismissQuestions } from "../line/LinePanel";
import { plainError } from "../ui/plainError";
import { dismissNeeds, keepNeeds } from "../unread/needsSeen";
import type { NeedAct, Snooze } from "./api";
import { canSetAside, canSnooze } from "./page";
import type { Shown } from "./shown";
import { actOnNeed, heldKeyOf, UNDO_MS, useNeedsYou, type Held } from "./store";

// What is done to many of Needs you's rows at once, from its page: set
// aside as not needed, or snoozed; said once, with one Undo for all of it.
// A session is told what was set aside of its own only once Undo is gone,
// so Undo takes back all it says it does.

/** Telling a session what of its own was set aside, and the floor's need
 *  that tells it of. */
interface Tell {
  need: string;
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
  /** The floor's needs it set aside here, those its sessions are told of
   *  too. */
  needs: string[];
  /** What tells sessions, once Undo is gone. */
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

const refusedOf = (failed: readonly Failed<unknown>[], what: string): string | null =>
  failed.length ? `${failed.length} ${failed.length === 1 ? "wasn’t" : "weren’t"} ${what}: ${plainError(failed[0]!.why)}` : null;

/** Those taken back while Undo was offered, whose sessions are never told. */
const takenBack = new WeakSet<Bulk>();

/** Tells the sessions of `bulk` what was set aside of their own; what
 *  couldn't be told waits on you again, and is said. */
const tellAll = async (bulk: Bulk): Promise<void> => {
  const failed = await inTurns(bulk.tells, ({ tell }) => tell());
  if (!failed.length) return;
  keepNeeds(failed.map((f) => f.of.need));
  offer({ said: "Not every session could be told", items: [], back: bulk.back, needs: [], tells: [], refused: refusedOf(failed, "told") });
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
 *  `aside` here, those `tells` tells their sessions of too: each row leaves
 *  at once, its hub's floor is read once after, and what was done is said
 *  once. A row whose item wasn't taken comes back, its needs with it. */
const actOnAll = async (
  rows: readonly Shown[],
  act: NeedAct,
  back: NeedAct,
  { aside = [], tells = [] }: { aside?: string[]; tells?: Tell[] },
  said: (n: number) => string,
): Promise<void> => {
  const held = rows.flatMap((s) => (s.item ? [{ hubId: s.hubId, item: s.item, need: s.need }] : []));
  const keys = new Set(held.map((h) => heldKeyOf(h.hubId, h.item.id)));
  const needs = [...aside, ...tells.map((t) => t.need)];
  useNeedsYou.setState((s) => ({ settling: { ...s.settling, ...Object.fromEntries([...keys].map((k) => [k, true as const])) } }));
  if (needs.length) dismissNeeds(needs);
  const done: Held[] = [];
  const failed = await inTurns(held, async ({ hubId, item }) => {
    await actOnNeed(hubId, item.id, item.revision ? { ...act, revision: item.revision } : act);
    const now = useNeedsYou.getState().items[hubId]?.find((x) => x.id === item.id);
    if (now && (back.act !== "undo" || now.undo)) done.push({ hubId, need: now });
  });
  const returned = new Set(failed.flatMap((f) => (f.of.need ? [f.of.need.key] : [])));
  if (returned.size) keepNeeds([...returned]);
  useNeedsYou.setState((s) => ({ settling: without(s.settling, keys) }));
  readFloor([...new Set(rows.map((s) => s.hubId))]);
  const taken = rows.length - failed.length;
  const final = held.length - failed.length - done.length;
  offer({
    said: taken ? `${said(taken)}${final ? `, ${final} of them for good` : ""}` : "None of it was taken",
    items: done,
    back,
    needs: needs.filter((k) => !returned.has(k)),
    tells: tells.filter((t) => !returned.has(t.need)),
    refused: refusedOf(failed, "taken"),
  });
};
/** How a floor need is set aside: a question on a session's line is
 *  dismissed on it, and a session whose turn ended asking is told, as their
 *  rows' own Dismiss does; anything else is set aside here. */
const asideOf = (need: FloorNeed, sessions: Readonly<Record<string, Session>>): { line: string } | { asked: Session } | null => {
  const key = sessionKeyOfItem(need);
  if (key && isLineNeed(need)) return { line: need.id.slice("line:".length) };
  const session = key ? sessions[key] : undefined;
  return session?.state === "asking" && session.asked ? { asked: session } : null;
};

/** Sets those of `rows` that may be set aside as not needed: the rest are
 *  left as they are. */
export const setAsideAll = (rows: readonly Shown[]): Promise<void> => {
  const picked = rows.filter(canSetAside);
  const sessions = useDesk.getState().sessions;
  const needs = picked.flatMap((s) => (s.need ? [{ need: s.need, how: asideOf(s.need, sessions) }] : []));
  const tells = needs.flatMap(({ need, how }): Tell[] =>
    !how
      ? []
      : [{ need: need.key, tell: "line" in how ? () => dismissQuestions([how.line], need.machine) : () => hubFor(how.asked)?.dismissAsked(how.asked.id) ?? Promise.resolve() }],
  );
  const aside = needs.flatMap(({ need, how }) => (how ? [] : [need.key]));
  return actOnAll(picked, { act: "dismiss" }, { act: "undo" }, { aside, tells }, (n) => `${n} set aside as not needed`);
};

/** Snoozes those of `rows` that may be snoozed until `until`. */
export const snoozeAll = (rows: readonly Shown[], until: Snooze): Promise<void> =>
  actOnAll(rows.filter(canSnooze), { act: "snooze", until }, { act: "wake" }, {}, (n) => `${n} snoozed`);

/** Takes back what was just done to many at once: its sessions are never
 *  told. */
export const undoBulk = async (): Promise<void> => {
  const last = useBulk.getState().last;
  if (!last) return;
  takenBack.add(last);
  useBulk.setState({ last: null });
  if (last.needs.length) keepNeeds(last.needs);
  const failed = await inTurns(last.items, ({ hubId, need }) => actOnNeed(hubId, need.id, last.back));
  readFloor([...new Set(last.items.map((h) => h.hubId))]);
  if (failed.length)
    offer({ ...last, said: "Not all of it could be taken back", items: failed.map((f) => f.of), needs: [], tells: [], refused: refusedOf(failed, "taken back") });
};
