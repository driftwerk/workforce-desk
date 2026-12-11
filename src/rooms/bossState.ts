import { useEffect, useRef } from "react";
import { create } from "zustand";
import type { DeliveryKind } from "../chat/types";
import { bossOf } from "../hub/client";
import type { HubRef } from "../hub/net";
import type { BossStanding, BossState, DeskExtras } from "../hub/types";
import { overseerShown } from "./Overseer";

// The hub pushes nothing when a boss's conversation changes where it
// stands, so its DM reads it on opening, as its turns and messages come
// and go, and every so often while it shows.

/** How often a shown boss conversation's standing is read again. */
export const BOSS_STATE_EVERY_MS = 15_000;

/** Each DM's boss state, by agent key: null where there's nothing to show
 *  (not a boss, or an older hub); absent until read. */
export const useBossStates = create<Record<string, BossState | null>>(() => ({}));

/** The latest read asked of each DM's boss: an earlier one answering after
 *  it is dropped. */
const asked = new Map<string, number>();

/** Reads the state of DM `key`'s boss, `agent` on `hub`, again: what is
 *  known of it after. One that can't be read keeps what was known. */
export const readBossState = (key: string, hub: HubRef, agent: string): Promise<BossState | null | undefined> => {
  const n = (asked.get(key) ?? 0) + 1;
  asked.set(key, n);
  return bossOf(hub, agent)
    .state()
    .then(
      (state) => {
        if (asked.get(key) === n) useBossStates.setState({ [key]: state });
      },
      (e: unknown) => console.warn(`couldn’t read where ${agent}’s conversation stands:`, e),
    )
    .then(() => useBossStates.getState()[key]);
};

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

/** The DMs whose boss state is read every `BOSS_STATE_EVERY_MS`, by key:
 *  one timer each, however many views show it. */
const kept = new Map<string, { views: number; stop: () => void }>();

/** Keeps DM `key`'s boss state read while Desk is in sight, and once more
 *  as it comes back into sight, until every view that asked lets it go. */
const keepRead = (key: string, hub: HubRef, agent: string): (() => void) => {
  const found = kept.get(key);
  if (found) found.views++;
  else {
    const again = () => {
      if (document.visibilityState === "visible") void readBossState(key, hub, agent);
    };
    const every = window.setInterval(again, BOSS_STATE_EVERY_MS);
    document.addEventListener("visibilitychange", again);
    kept.set(key, {
      views: 1,
      stop: () => {
        window.clearInterval(every);
        document.removeEventListener("visibilitychange", again);
      },
    });
  }
  return () => {
    const k = kept.get(key);
    if (!k || --k.views > 0) return;
    k.stop();
    kept.delete(key);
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
  useEffect(() => (shown && live && key && hub && agent ? keepRead(key, hub, agent) : undefined), [shown, live, key, hub, agent]);
  return state;
}
