import { create } from "zustand";
import type { FloorNeed } from "../floor/merge";
import { isLineNeed } from "../floor/NeedRow";
import { sessionKeyOfItem } from "../floor/needs";
import { ask as readFloor } from "../floor/store";
import type { MachineId } from "../hub/machines";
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

/** What was just done to many at once: what to say, what takes it back,
 *  and why some of it wasn't taken. */
export interface Bulk {
  said: string;
  /** The items it settled that can be taken back, as they were after. */
  items: Held[];
  /** What takes each of `items` back. */
  back: NeedAct;
  /** The floor's needs it set aside. */
  needs: string[];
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
const inTurns = async <T>(all: readonly T[], each: (t: T) => Promise<void>): Promise<Failed<T>[]> => {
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

/** Offers `bulk`, with Undo, for `UNDO_MS`. */
const offer = (bulk: Bulk): void => {
  useBulk.setState({ last: bulk });
  setTimeout(() => useBulk.setState((s) => (s.last === bulk ? { last: null } : s)), UNDO_MS);
};

const refusedOf = (failed: readonly Failed<unknown>[]): string | null =>
  failed.length ? `${failed.length} ${failed.length === 1 ? "wasn’t" : "weren’t"} taken: ${plainError(failed[0]!.why)}` : null;

/** Does `act` with each of `rows`' items, sets their floor needs `kept`
 *  aside here, and tells their sessions what `told` tells them: each row
 *  leaves at once, its hub's floor is read once after, and what was done is
 *  said once. */
const actOnAll = async (
  rows: readonly Shown[],
  act: NeedAct,
  back: NeedAct,
  { kept = [], told = [] }: { kept?: string[]; told?: (() => Promise<unknown>)[] },
  said: (n: number) => string,
): Promise<void> => {
  const held = rows.flatMap((s): Held[] => (s.item ? [{ hubId: s.hubId, need: s.item }] : []));
  const keys = new Set(held.map((h) => heldKeyOf(h.hubId, h.need.id)));
  useNeedsYou.setState((s) => ({ settling: { ...s.settling, ...Object.fromEntries([...keys].map((k) => [k, true as const])) } }));
  if (kept.length) dismissNeeds(kept);
  const done: Held[] = [];
  const failed = [
    ...(await inTurns(held, async ({ hubId, need }) => {
      await actOnNeed(hubId, need.id, need.revision ? { ...act, revision: need.revision } : act);
      const now = useNeedsYou.getState().items[hubId]?.find((x) => x.id === need.id);
      if (now && (back.act !== "undo" || now.undo)) done.push({ hubId, need: now });
    })),
    ...(await inTurns(told, async (tell) => void (await tell()))),
  ];
  useNeedsYou.setState((s) => ({ settling: without(s.settling, keys) }));
  readFloor([...new Set(rows.map((s) => s.hubId))]);
  offer({ said: said(rows.length - failed.length), items: done, back, needs: kept, refused: refusedOf(failed) });
};

/** How a floor need is set aside: a question on a session's line is
 *  dismissed on it, and a session whose turn ended asking is told, as their
 *  rows' own Dismiss does, neither of which can be taken back; anything
 *  else is set aside here. */
const asideOf = (need: FloorNeed, sessions: Readonly<Record<string, Session>>): { line: string } | { asked: Session } | null => {
  const key = sessionKeyOfItem(need);
  if (key && isLineNeed(need)) return { line: need.id.slice("line:".length) };
  const session = key ? sessions[key] : undefined;
  return session?.state === "asking" && session.asked ? { asked: session } : null;
};

/** Sets those of `rows` that may be set aside as not needed: the rest are
 *  left as they are. */
export const setAsideAll = (rows: readonly Shown[]): Promise<void> => {
  const aside = rows.filter(canSetAside);
  const sessions = useDesk.getState().sessions;
  const needs = aside.flatMap((s) => (s.need ? [{ need: s.need, how: asideOf(s.need, sessions) }] : []));
  const lines = needs.reduce(
    (by, { need, how }) => (how && "line" in how ? by.set(need.machine, [...(by.get(need.machine) ?? []), how.line]) : by),
    new Map<MachineId | undefined, string[]>(),
  );
  const told = [
    ...[...lines].map(([machine, ids]) => () => dismissQuestions(ids, machine)),
    ...needs.flatMap(({ how }) => (how && "asked" in how ? [() => hubFor(how.asked)?.dismissAsked(how.asked.id) ?? Promise.resolve()] : [])),
  ];
  const kept = needs.flatMap(({ need, how }) => (how ? [] : [need.key]));
  return actOnAll(aside, { act: "dismiss" }, { act: "undo" }, { kept, told }, (n) => `${n} set aside as not needed`);
};

/** Snoozes those of `rows` that may be snoozed until `until`. */
export const snoozeAll = (rows: readonly Shown[], until: Snooze): Promise<void> =>
  actOnAll(rows.filter(canSnooze), { act: "snooze", until }, { act: "wake" }, {}, (n) => `${n} snoozed`);

/** Takes back what was just done to many at once. */
export const undoBulk = async (): Promise<void> => {
  const last = useBulk.getState().last;
  if (!last) return;
  useBulk.setState({ last: null });
  if (last.needs.length) keepNeeds(last.needs);
  const failed = await inTurns(last.items, ({ hubId, need }) => actOnNeed(hubId, need.id, last.back));
  readFloor([...new Set(last.items.map((h) => h.hubId))]);
  if (failed.length) offer({ ...last, said: "Not all of it could be taken back", items: failed.map((f) => f.of), needs: [], refused: refusedOf(failed) });
};
