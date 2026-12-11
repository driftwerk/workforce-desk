import { useEffect, useRef } from "react";
import { create, type StoreApi } from "zustand";
import type { DeliveryKind } from "../chat/types";
import { bossOf } from "../hub/client";
import type { HubRef } from "../hub/net";
import type { BossStanding, BossState, BossWork, DeskExtras } from "../hub/types";
import { overseerShown } from "./Overseer";

// The hub pushes nothing when a boss's conversation changes where it
// stands, so its DM reads it on opening, as its turns and messages come
// and go, and every so often while it shows.

/** How often a shown boss conversation's standing is read again. */
export const BOSS_STATE_EVERY_MS = 15_000;

/** Each DM's boss state, by agent key: null where there's nothing to show
 *  (not a boss, or an older hub); absent until read. */
export const useBossStates = create<Record<string, BossState | null>>(() => ({}));

/** Each conversing boss's work lists and watches, by agent key, as
 *  `useBossStates` keeps its state. */
export const useBossWorks = create<Record<string, BossWork | null>>(() => ({}));

/** A reader of what the hub says of a boss into `store`: what is known of
 *  it after each read. An earlier read answering after a later one is
 *  dropped; one that can't be read keeps what was known. */
const readerOf = <T>(store: StoreApi<Record<string, T | null>>, ask: (hub: HubRef, agent: string) => Promise<T | null>, what: string) => {
  const asked = new Map<string, number>();
  return (key: string, hub: HubRef, agent: string): Promise<T | null | undefined> => {
    const n = (asked.get(key) ?? 0) + 1;
    asked.set(key, n);
    return ask(hub, agent)
      .then(
        (read) => {
          if (asked.get(key) === n) store.setState({ [key]: read });
        },
        (e: unknown) => console.warn(`couldn’t read ${what} of ${agent}:`, e),
      )
      .then(() => store.getState()[key]);
  };
};

/** Reads the state of DM `key`'s boss, `agent` on `hub`, again: what is
 *  known of it after. */
export const readBossState = readerOf(useBossStates, (hub, agent) => bossOf(hub, agent).state(), "where the conversation stands");

/** Reads the work lists and watches of `key`'s boss, `agent` on `hub`,
 *  again: what is known of them after. */
export const readBossWork = readerOf(useBossWorks, (hub, agent) => bossOf(hub, agent).work(), "the work list");

/** Whether `state` is of a boss whose DM is its conversation. */
export const conversing = (state: BossState | null | undefined): state is BossState => state?.runtime === "conversation";

/** Whether a delivery into a conversing boss's DM is its own post to you
 *  (`crew.tell_person`), a message like any other: an update with none of
 *  what a classic update is shown from. */
export const toldYou = (delivery: DeliveryKind | undefined, extras: DeskExtras | undefined): boolean => delivery === "update" && !overseerShown(extras);

const RANK: Record<BossStanding["doing"], number> = { paused: 0, running: 1, waiting: 2 };

/** The conversation a banner shows: one that is paused first, then one
 *  that is running; none for a classic boss. */
export const shownStanding = (state: BossState | null | undefined): BossStanding | null =>
  conversing(state) ? ([...state.conversations].sort((a, b) => RANK[a.doing] - RANK[b.doing])[0] ?? null) : null;

/** The pauses Resume lifts: your Stop, and failing turns. The rest lift by
 *  themselves, or when you write to it ("go on"). */
const RESUMED: ReadonlySet<string> = new Set(["stop", "failing"]);

/** Whether Resume lifts what paused `s`. */
export const resumable = (s: BossStanding): boolean => !!s.paused && RESUMED.has(s.paused.why);

/** What is read every `BOSS_STATE_EVERY_MS`, by what and whose: one
 *  timer each, however many views show it. */
const kept = new Map<string, { views: number; stop: () => void }>();

/** Keeps `read` run while Desk is in sight, and once more as it comes back
 *  into sight, until every view that asked for `id` lets it go. */
const keepRead = (id: string, read: () => void): (() => void) => {
  const found = kept.get(id);
  if (found) found.views++;
  else {
    const again = () => {
      if (document.visibilityState === "visible") read();
    };
    const every = window.setInterval(again, BOSS_STATE_EVERY_MS);
    document.addEventListener("visibilitychange", again);
    kept.set(id, {
      views: 1,
      stop: () => {
        window.clearInterval(every);
        document.removeEventListener("visibilitychange", again);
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
const moved = (state: BossState): string => state.conversations.map((c) => `${c.scope}:${c.doing}:${c.pending}:${c.openWork}:${c.openWatches}`).join("|");

/** `key`'s boss, `agent` on `hub`, as the Floor shows it while `shown`: its
 *  state, and, while it is a conversation, its work lists and watches,
 *  read again as its state moves and every `BOSS_STATE_EVERY_MS`. A
 *  classic boss has no work here. */
export function useBossWork(
  key: string | null | undefined,
  hub: HubRef | undefined,
  agent: string | undefined,
  shown: boolean,
): { state: BossState | null | undefined; work: BossWork | null | undefined } {
  const state = useBossState(key, hub, agent, shown, null);
  const work = useBossWorks((s) => (key ? s[key] : undefined));
  const live = conversing(state);
  const at = live ? moved(state) : null;
  useEffect(() => {
    if (shown && at !== null && key && hub && agent) void readBossWork(key, hub, agent);
  }, [at, shown, key, hub, agent]);
  useEffect(
    () => (shown && live && key && hub && agent ? keepRead(`work:${key}`, () => void readBossWork(key, hub, agent)) : undefined),
    [shown, live, key, hub, agent],
  );
  return { state, work: live ? work : undefined };
}
