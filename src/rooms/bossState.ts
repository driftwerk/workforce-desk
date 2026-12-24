import { useEffect, useRef } from "react";
import { create, type StoreApi } from "zustand";
import { splitKey } from "../chat/thread";
import { bossOf } from "../hub/client";
import type { HubRef } from "../hub/net";
import type { BossStanding, BossState, BossUpdates, BossWork } from "../hub/types";

// The hub pushes nothing when a boss's conversation changes where it
// stands, so its DM reads it on opening, as its turns and messages come
// and go, and every so often while it shows.

/** How often a shown boss conversation's standing is read again. */
export const BOSS_STATE_EVERY_MS = 15_000;

/** Each DM's boss state, by agent key, and each group's boss conversation's
 *  by its key: null where there's nothing to show (not a boss, an older hub,
 *  or never read in time); absent until read. */
export const useBossStates = create<Record<string, BossState | null>>(() => ({}));

/** Each conversing boss's work lists and watches, by agent key, as
 *  `useBossStates` keeps its state. */
export const useBossWorks = create<Record<string, BossWork | null>>(() => ({}));

/** Each conversing boss's update settings for you, by agent key, as
 *  `useBossStates` keeps its state. */
export const useBossUpdatesOf = create<Record<string, BossUpdates | null>>(() => ({}));

/** A reader of what the hub says of a boss into `store`: what is known of
 *  it after each read. An earlier read answering after a later one is
 *  dropped; one that reads as before keeps what was known as it was, and
 *  one that can't be read keeps it too, or marks it null if nothing was.
 *  Its `known` takes what the hub answered otherwise (to a change) as what
 *  is known now, so no read asked before it lands over it. */
const readerOf = <T>(store: StoreApi<Record<string, T | null>>, ask: (hub: HubRef, agent: string, scope?: string) => Promise<T | null>, what: string) => {
  const asked = new Map<string, number>();
  const known = (key: string, value: T | null) => {
    asked.set(key, (asked.get(key) ?? 0) + 1);
    store.setState({ [key]: value });
  };
  const read = (key: string, hub: HubRef, agent: string): Promise<T | null | undefined> => {
    const n = (asked.get(key) ?? 0) + 1;
    asked.set(key, n);
    return ask(hub, agent, splitKey(key).boss?.scope)
      .then(
        (read) => {
          if (asked.get(key) === n && JSON.stringify(read) !== JSON.stringify(store.getState()[key])) store.setState({ [key]: read });
        },
        (e: unknown) => {
          console.warn(`couldn’t read ${what} of ${agent}:`, e);
          if (asked.get(key) === n && !(key in store.getState())) store.setState({ [key]: null });
        },
      )
      .then(() => store.getState()[key]);
  };
  return Object.assign(read, { known });
};

/** Reads the state of DM `key`'s boss, `agent` on `hub`, again (of its
 *  group alone for a group's boss conversation): what is known of it after. */
export const readBossState = readerOf(useBossStates, (hub, agent, scope) => bossOf(hub, agent, scope).state(), "where the conversation stands");

/** Reads the work lists and watches of `key`'s boss, `agent` on `hub`,
 *  again: what is known of them after. */
export const readBossWork = readerOf(useBossWorks, (hub, agent, scope) => bossOf(hub, agent, scope).work(), "the work list");

/** Reads the update settings of `key`'s boss, `agent` on `hub`, again:
 *  what is known of them after. */
export const readBossUpdates = readerOf(useBossUpdatesOf, (hub, agent, scope) => bossOf(hub, agent, scope).updates(), "the update settings");

/** Whether `state` is of a boss whose DM is its conversation. */
export const conversing = (state: BossState | null | undefined): state is BossState => state?.runtime === "conversation";

const RANK: Record<BossStanding["doing"], number> = { paused: 0, running: 1, waiting: 2 };

/** The conversation a banner shows: one that is paused first, then one
 *  that is running; none for a classic boss. */
export const shownStanding = (state: BossState | null | undefined): BossStanding | null =>
  conversing(state) ? ([...state.conversations].sort((a, b) => RANK[a.doing] - RANK[b.doing])[0] ?? null) : null;

/** The pauses an older hub's Resume lifts: your Stop, and failing turns.
 *  A newer one says of each pause whether its Resume lifts it. */
const RESUMED: ReadonlySet<string> = new Set(["stop", "failing"]);

/** Whether Resume lifts a pause for `why`, its hub saying so where it does
 *  (`said`). */
export const liftsPause = (why: string | null | undefined, said?: boolean | null): boolean =>
  !!why && (typeof said === "boolean" ? said : RESUMED.has(why));

/** Whether Resume lifts what paused `s`. */
export const resumable = (s: BossStanding): boolean => liftsPause(s.paused?.why, s.resumable);

/** What is read every `BOSS_STATE_EVERY_MS`, by what and whose: one
 *  timer each, however many views show it. */
const kept = new Map<string, { views: number; stop: () => void }>();

/** Keeps `read` run while Desk is in sight: `every` so often, once more as
 *  it comes back into sight, and whenever `follow` calls it, until every
 *  view that asked for `id` lets it go. */
export const keepRead = (id: string, read: () => void, follow?: (again: () => void) => () => void, every = BOSS_STATE_EVERY_MS): (() => void) => {
  const found = kept.get(id);
  if (found) found.views++;
  else {
    const again = () => {
      if (document.visibilityState === "visible") read();
    };
    const timer = window.setInterval(again, every);
    document.addEventListener("visibilitychange", again);
    const unfollow = follow?.(again);
    kept.set(id, {
      views: 1,
      stop: () => {
        window.clearInterval(timer);
        document.removeEventListener("visibilitychange", again);
        unfollow?.();
      },
    });
  }
  return () => {
    const k = kept.get(id);
    if (!k || --k.views > 0) return;
    k.stop();
    kept.delete(id);
  };
};

/** DM `key`'s boss state, kept read while `shown`: on opening, and while
 *  it is a conversation, each time `again` changes and every
 *  `BOSS_STATE_EVERY_MS`. */
export function useBossState(
  key: string | null | undefined,
  hub: HubRef | undefined,
  agent: string | undefined,
  shown: boolean,
  again: unknown,
): BossState | null | undefined {
  const state = useBossStates((s) => (key ? s[key] : undefined));
  const live = conversing(state);
  const last = useRef(again);
  useEffect(() => {
    if (shown && key && hub && agent) void readBossState(key, hub, agent);
  }, [shown, key, hub, agent]);
  useEffect(() => {
    if (Object.is(last.current, again)) return;
    last.current = again;
    if (shown && live && key && hub && agent) void readBossState(key, hub, agent);
  }, [again, shown, live, key, hub, agent]);
  useEffect(
    () => (shown && live && key && hub && agent ? keepRead(`state:${key}`, () => void readBossState(key, hub, agent)) : undefined),
    [shown, live, key, hub, agent],
  );
  return state;
}

/** What moves when a boss's work list or watches may have: where each of
 *  its conversations stands, and how much each holds. */
const moved = (state: BossState | null | undefined): string =>
  conversing(state) ? state.conversations.map((c) => `${c.scope}:${c.doing}:${c.openWork}:${c.openWatches}`).join("|") : "";

/** Calls `again` now, and each time `key`'s boss state moves. */
export const followMoves =
  (key: string) =>
  (again: () => void): (() => void) => {
    again();
    return useBossStates.subscribe((now, before) => {
      if (moved(now[key]) !== moved(before[key])) again();
    });
  };

/** `key`'s boss, `agent` on `hub`, as its conversation shows it while `shown`: its
 *  state, and, while it is a conversation, its work lists and watches,
 *  read once, again as its state moves and every `BOSS_STATE_EVERY_MS`,
 *  however many views show it. A classic boss has no work here. */
export function useBossWork(
  key: string | null | undefined,
  hub: HubRef | undefined,
  agent: string | undefined,
  shown: boolean,
): { state: BossState | null | undefined; work: BossWork | null | undefined } {
  const state = useBossState(key, hub, agent, shown, null);
  const work = useBossWorks((s) => (key ? s[key] : undefined));
  const live = conversing(state);
  useEffect(
    () => (shown && live && key && hub && agent ? keepRead(`work:${key}`, () => void readBossWork(key, hub, agent), followMoves(key)) : undefined),
    [shown, live, key, hub, agent],
  );
  return { state, work: live ? work : undefined };
}

/** `key`'s boss's update settings for you, `agent` on `hub`, kept read
 *  while `shown`: once, and every `BOSS_STATE_EVERY_MS`, however many views
 *  show them. Null where there are none to show. */
export function useBossUpdates(key: string | null | undefined, hub: HubRef | undefined, agent: string | undefined, shown: boolean): BossUpdates | null | undefined {
  const updates = useBossUpdatesOf((s) => (key ? s[key] : undefined));
  useEffect(
    () =>
      shown && key && hub && agent
        ? keepRead(
            `updates:${key}`,
            () => void readBossUpdates(key, hub, agent),
            (again) => {
              again();
              return () => {};
            },
          )
        : undefined,
    [shown, key, hub, agent],
  );
  return updates;
}
