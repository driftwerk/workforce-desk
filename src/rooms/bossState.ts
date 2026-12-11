import { useEffect } from "react";
import { create } from "zustand";
import { bossOf } from "../hub/client";
import type { HubRef } from "../hub/net";
import type { BossStanding, BossState } from "../hub/types";

// A boss that runs its DM as one conversation says where that conversation
// stands: working, waiting on what, or paused and why. The hub pushes
// nothing for it, so its DM reads it on opening, as its turns and messages
// come and go, and every so often while it shows.

/** How often a shown boss conversation's standing is read again. */
export const BOSS_STATE_EVERY_MS = 15_000;

/** Each DM's boss state, by agent key: null where there's nothing to show
 *  (not a boss, or an older hub); absent until read. */
export const useBossStates = create<Record<string, BossState | null>>(() => ({}));

/** Reads the state of DM `key`'s boss, `agent` on `hub`, again. One that
 *  can't be read keeps what was shown. */
export const readBossState = (key: string, hub: HubRef, agent: string): Promise<void> =>
  bossOf(hub, agent)
    .state()
    .then(
      (state) => useBossStates.setState({ [key]: state }),
      (e: unknown) => console.warn(`couldn’t read where ${agent}’s conversation stands:`, e),
    );

/** Whether `state` is of a boss whose DM is its conversation. */
export const conversing = (state: BossState | null | undefined): state is BossState => state?.runtime === "conversation";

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
  const changed = live && again;
  useEffect(() => {
    if (shown && key && hub && agent) void readBossState(key, hub, agent);
  }, [shown, key, hub, agent, changed]);
  useEffect(() => {
    if (!shown || !live || !key || !hub || !agent) return;
    const every = window.setInterval(() => void readBossState(key, hub, agent), BOSS_STATE_EVERY_MS);
    return () => window.clearInterval(every);
  }, [shown, live, key, hub, agent]);
  return state;
}
