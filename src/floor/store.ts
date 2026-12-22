import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { useChat } from "../chat/store";
import { accountsOn, useAccounts } from "../engines/accounts";
import { FEATURES, type HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { deskListeners, useDesk } from "../hub/store";
import { floorOf, type Choice } from "../hub/floor";
import type { DeskEvent, FloorView, LineAsked, Need, UsageView, WorkUsageView } from "../hub/types";
import { useLine } from "../line/store";
import { usePlans as useBossPlans } from "../crew/planStore";
import { missing } from "../overview/store";
import { plainError } from "../ui/plainError";
import { useWatching, watched } from "../unread/watching";
import { scoped, useFloorScope } from "./scope";
import { useLayout } from "../groups/store";
import { answeredInRoom, stillNeeds, useNeedsDismissed, useNeedsSeen, yourPosts } from "../unread/needsSeen";
import { merged, type Merged } from "./merge";
import { countsByItem } from "./needs";
import { nextLocalMidnight, startOfLocalDay } from "./time";
import { board, type Board } from "./accountCards";
import { usePlansUi } from "./planLinks";
import { keyOf } from "../hub/machines";

/** What Desk knows of one hub's floor. */
export interface HubFloor {
  state: "loading" | "ready" | "failed" | "unsupported";
  floor: FloorView | null;
  usage: UsageView | null;
  /** Each background work's use of the plans; absent from an older hub. */
  work?: WorkUsageView | null;
  /** The hub's clock less this computer's, from `asOf` when it was read. */
  offset: number;
  /** The last read failed; what's shown is from `at`. */
  stale: boolean;
  at: string | null;
}

/** A need answered elsewhere before Desk's answer reached the hub: gone
 *  from the floor, said once until the hub is read again by a read begun
 *  after `read`, the last one begun when Desk heard. */
export interface Answered {
  hubId: string;
  need: Need;
  read: number;
}

interface FloorStore {
  hubs: Record<string, HubFloor>;
  /** Answers on their way, by need key (`hub/need`). */
  deciding: Record<string, Choice>;
  /** Why an answer didn't go through, by need key. */
  problems: Record<string, string>;
  answered: Record<string, Answered>;
  /** Hubs whose link is up and says when their floor changes. */
  heard: Record<string, true>;
  /** The start of the person's day the floor was last read for. */
  day: number;
  /** Reads a hub's floor and usage; a read asked for while one runs follows it. */
  load: (hubId: string) => Promise<void>;
  decide: (hubId: string, need: Need, choice: Choice) => Promise<void>;
}

const blank = (): HubFloor => ({ state: "loading", floor: null, usage: null, offset: 0, stale: false, at: null });

const accountOf = (hubId: string): HubAccount | undefined => useChat.getState().hubs.find((h) => h.id === hubId);

const sameAccount = (a: HubAccount | undefined, b: HubAccount | undefined): boolean => !!a && !!b && a.url === b.url && a.revision === b.revision;

const running = new Map<string, Promise<void>>();
const again = new Set<string>();
/** How many reads of each hub's floor have begun. */
const begun = new Map<string, number>();

const without = <V>(record: Record<string, V>, drop: (key: string, v: V) => boolean): Record<string, V> =>
  Object.fromEntries(Object.entries(record).filter(([k, v]) => !drop(k, v)));

const ofHub = (hubId: string) => (key: string) => key.startsWith(`${hubId}/`);

export const useFloor = create<FloorStore>((set, get) => {
  const put = (hubId: string, f: (was: HubFloor) => HubFloor) => set((s) => ({ hubs: { ...s.hubs, [hubId]: f(s.hubs[hubId] ?? blank()) } }));

  const read = async (hubId: string): Promise<void> => {
    const hub = accountOf(hubId);
    if (!hub) return;
    const day = startOfLocalDay(Date.now() + Math.min(0, useFloor.getState().hubs[hubId]?.offset ?? 0));
    const nth = (begun.get(hubId) ?? 0) + 1;
    begun.set(hubId, nth);
    const api = floorOf(hub);
    const [floor, usage, work] = await Promise.allSettled([api.floor(day).then((view) => ({ view, receivedAt: Date.now() })), api.usage(), api.workUsage()]);
    if (!sameAccount(accountOf(hubId), hub)) return;
    if (floor.status === "rejected") {
      if (missing(floor.reason)) return put(hubId, () => ({ ...blank(), state: "unsupported" }));
      return put(hubId, (was) => (was.floor ? { ...was, state: "ready", stale: true } : { ...was, state: "failed" }));
    }
    const { view: raw, receivedAt } = floor.value;
    const view = asAgents(raw);
    const listed = new Set(view.needs.map((n) => `${hubId}/${n.id}`));
    set((s) => ({
      day: day.getTime(),
      hubs: {
        ...s.hubs,
        [hubId]: {
          state: "ready",
          floor: { ...view, needs: view.needs.filter((n) => (s.answered[`${hubId}/${n.id}`]?.read ?? 0) < nth) },
          usage: usage.status === "fulfilled" ? usage.value : missing(usage.reason) ? null : (s.hubs[hubId]?.usage ?? null),
          work: work.status === "fulfilled" ? work.value : missing(work.reason) ? null : (s.hubs[hubId]?.work ?? null),
          offset: Date.parse(view.asOf) - receivedAt,
          stale: false,
          at: new Date(receivedAt).toISOString(),
        },
      },
      deciding: without(s.deciding, (k) => ofHub(hubId)(k) && !listed.has(k)),
      problems: without(s.problems, (k) => ofHub(hubId)(k) && !listed.has(k)),
      answered: without(s.answered, (k, a) => ofHub(hubId)(k) && a.read < nth),
    }));
  };

  return {
    hubs: {},
    deciding: {},
    problems: {},
    answered: {},
    heard: {},
    day: startOfLocalDay().getTime(),
    load: (hubId) => {
      const now = running.get(hubId);
      if (now) {
        again.add(hubId);
        return now;
      }
      const p = (async () => {
        do {
          again.delete(hubId);
          await read(hubId);
        } while (again.has(hubId));
      })().finally(() => running.delete(hubId));
      running.set(hubId, p);
      return p;
    },
    decide: async (hubId, need, choice) => {
      const hub = accountOf(hubId);
      if (!hub || need.answer.kind !== "decide") return;
      const key = `${hubId}/${need.id}`;
      if (get().deciding[key]) return;
      set((s) => ({ deciding: { ...s.deciding, [key]: choice }, problems: without(s.problems, (k) => k === key) }));
      try {
        await floorOf(hub).decide(need.answer.at, choice);
        ask([hubId]);
      } catch (e) {
        set((s) => ({ deciding: without(s.deciding, (k) => k === key) }));
        if (e instanceof HubError && e.status === 409 && need.answer.at.kind === "plan") {
          // The boss changed the plan since it was read: its newest revision
          // is asked again, as it is now.
          set((s) => ({ problems: { ...s.problems, [key]: "The plan changed since you read it. This is its newest revision: look at it again." } }));
          ask([hubId]);
          // Its card shows the newest revision, to look at before approving.
          void useBossPlans.getState().fetch(need.answer.at.plan);
        } else if (e instanceof HubError && e.status === 409) {
          put(hubId, (was) => (was.floor ? { ...was, floor: { ...was.floor, needs: was.floor.needs.filter((n) => n.id !== need.id) } } : was));
          set((s) => ({ answered: { ...s.answered, [key]: { hubId, need, read: begun.get(hubId) ?? 0 } } }));
        } else set((s) => ({ problems: { ...s.problems, [key]: plainError(e) } }));
      }
    },
  };
});

/** `view` with the boss a plan's need names (as a manager) read as the
 *  agent it is: it opens in its DM, by its name on the roster. A floor that
 *  lists no needs at all (a hub that leaves the field out) has none. */
const asAgents = (view: FloorView): FloorView => {
  const boss = (n: Need) => n.who.kind === "manager" && n.id.startsWith("plan:");
  const needs = view.needs ?? [];
  return { ...view, needs: needs.some(boss) ? needs.map((n) => (boss(n) ? { ...n, who: { ...n.who, kind: "agent" as const } } : n)) : needs };
};

/** How long reads asked for together wait, so they make one. */
export const SETTLE_MS = 250;

/** How often the floor is read while it's shown. */
export const TICK_MS = 60_000;

const asked = new Set<string>();
let settle: ReturnType<typeof setTimeout> | undefined;

/** Reads these hubs' floors once things settle. */
export const ask = (hubIds: readonly string[]): void => {
  hubIds.forEach((id) => asked.add(id));
  if (settle !== undefined || asked.size === 0) return;
  settle = setTimeout(() => {
    settle = undefined;
    const ids = [...asked];
    asked.clear();
    ids.forEach((id) => void useFloor.getState().load(id));
  }, SETTLE_MS);
};

const supported = (): string[] =>
  useChat
    .getState()
    .hubs.map((h) => h.id)
    .filter((id) => useFloor.getState().hubs[id]?.state !== "unsupported");

const everyHub = (): string[] => useChat.getState().hubs.map((h) => h.id);

/** The events of this computer's hub after which its floor may differ, while
 *  its link doesn't say so. */
const MOVES = new Set<DeskEvent["type"]>(["snapshot", "session", "removed", "activity"]);

/** The floor kept in step with the hubs: read when a hub is added or
 *  paired again (one removed is dropped), when its link says the floor
 *  changed (see `floorHeard`), when Desk comes forward (asking again of hubs
 *  that had none), again at midnight for the new day, and on this computer's hub
 *  whenever its events say a session or the crew moved. */
export const watchFloor = (): (() => void) => {
  const sync = (hubs: readonly HubAccount[], before: readonly HubAccount[]) => {
    const changed = hubs
      .filter(
        (h) =>
          !sameAccount(
            before.find((b) => b.id === h.id),
            h,
          ),
      )
      .map((h) => h.id);
    useFloor.setState((s) => {
      const gone = (k: string) => !hubs.some((h) => k === h.id || k.startsWith(`${h.id}/`));
      const fresh = (k: string) => changed.some((id) => k === id || ofHub(id)(k));
      return {
        hubs: { ...without(s.hubs, (k) => gone(k) || fresh(k)), ...Object.fromEntries(changed.map((id) => [id, blank()])) },
        deciding: without(s.deciding, (k) => gone(k) || fresh(k)),
        problems: without(s.problems, (k) => gone(k) || fresh(k)),
        answered: without(s.answered, (k) => gone(k) || fresh(k)),
        heard: without(s.heard, gone),
      };
    });
    ask(changed);
  };
  sync(useChat.getState().hubs, []);
  const unsubscribe = useChat.subscribe((s, prev) => s.hubs !== prev.hubs && sync(s.hubs, prev.hubs));
  const focused = () => ask(everyHub());
  window.addEventListener("focus", focused);
  const heard = (e: DeskEvent) => {
    const local = useChat.getState().hubs.find((h) => h.local)?.id;
    if (!local || !supported().includes(local)) return;
    // A question on a session's line changing where it stands (asked, gone
    // ahead without, answered, dismissed) moves the Floor, whatever the
    // hub's link says: its floor signal doesn't cover the lines.
    const lineQuestion = e.type === "line" && e.message.kind === "ask";
    // A boss's plan proposed, changed or approved: its need comes or goes.
    const plan = e.type === "plan";
    // Something waits on the person, or stopped waiting (a session the
    // line's loop guard stopped, and let carry on): the floor signal
    // doesn't cover it either.
    const needsYou = e.type === "activity" && (e.event.kind === "needs_you" || e.event.kind === "resumed");
    if (lineQuestion || plan || needsYou || (MOVES.has(e.type) && !useFloor.getState().heard[local])) ask([local]);
  };
  deskListeners.add(heard);
  let midnight: ReturnType<typeof setTimeout> | undefined;
  const atMidnight = () => {
    midnight = setTimeout(() => {
      useFloor.setState({ day: startOfLocalDay().getTime() });
      const behind = Math.max(0, ...Object.values(useFloor.getState().hubs).map((h) => -h.offset));
      const read = () => {
        ask(supported());
        atMidnight();
      };
      if (behind > 0) midnight = setTimeout(read, behind);
      else read();
    }, nextLocalMidnight().getTime() - Date.now());
  };
  atMidnight();
  return () => {
    unsubscribe();
    window.removeEventListener("focus", focused);
    deskListeners.delete(heard);
    clearTimeout(midnight);
  };
};

/** A hub's link said hello. One that says when its floor changes is read
 *  now and then on its word; one that had no floor is asked again. */
export const floorHeard = (hubId: string, features: ReadonlySet<string>): void => {
  if (!features.has(FEATURES.floor)) return floorUnheard(hubId);
  useFloor.setState((s) => ({
    heard: { ...s.heard, [hubId]: true },
    hubs: s.hubs[hubId]?.state === "unsupported" ? { ...s.hubs, [hubId]: blank() } : s.hubs,
  }));
  ask([hubId]);
};

/** A hub's link is down: its floor is read on the minute until it's back. */
export const floorUnheard = (hubId: string): void => {
  if (useFloor.getState().heard[hubId]) useFloor.setState((s) => ({ heard: without(s.heard, (k) => k === hubId) }));
};

/** The hubs the minute's read is for: those whose link isn't saying when
 *  their floor changes, those with work running, whose progress is never
 *  signalled, those whose last read failed, and those that said they have
 *  no floor: a hub that is starting up answers 404 for a moment, and one
 *  updated since has one. */
const unheard = (): string[] => {
  const { heard, hubs } = useFloor.getState();
  return everyHub().filter((id) => {
    const f = hubs[id];
    return !heard[id] || f?.stale || f?.state === "failed" || f?.state === "unsupported" || (f?.floor?.working.length ?? 0) > 0;
  });
};

/** Reads the floor now, of the hubs whose links don't keep it. */
export const tickFloor = (): void => ask(unheard());

/** Reads the floor every minute while `on`, of the hubs whose links don't
 *  keep it. */
export const useFloorTick = (on: boolean): void => {
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => ask(unheard()), TICK_MS);
    return () => clearInterval(t);
  }, [on]);
};

/** When `hubId`'s floor was last read: again whenever its link says the
 *  floor changed, so what waits on you there may have moved. */
export const useFloorRead = (hubId: string): string | null => useFloor((s) => s.hubs[hubId]?.at ?? null);

/** Whether this computer's hub has a floor: with an older one, the Floor
 *  and Activity stay as they were. */
export const useLocalFloor = (): boolean => {
  const localId = useChat((s) => s.hubs.find((h) => h.local)?.id);
  return useFloor((s) => !!localId && s.hubs[localId]?.state === "ready");
};

/** Every hub's floor as one, less the questions agents asked in DMs that
 *  are on screen here or were opened since (see `needsSeen`). */
export const useMerged = (): Merged => {
  const hubs = useFloor((s) => s.hubs);
  const list = useChat((s) => s.hubs);
  const seen = useNeedsSeen((s) => s.seen);
  const w = useWatching();
  const asked = useLine((s) => s.asked);
  const gone = useNeedsDismissed((s) => s.gone);
  const posts = useDesk((s) => yourPosts(s.timelines));
  // Under a pane showing one group's Floor: that group's alone.
  const scope = useFloorScope();
  const groups = useLayout().groups;
  const day = useFloor((s) => s.day);
  return useMemo(() => {
    const whole = merged(hubs, list);
    const all = scope ? scoped(whole, scope, groups, day) : whole;
    const needs = all.needs.filter(
      (n) => stillNeeds(n, seen, (key) => watched(w, key)) && !lineSettled(n, asked, NOT_WAITING) && !gone.has(n.key) && !answeredInRoom(n, posts),
    );
    const wentAhead = all.wentAhead.filter((n) => !lineSettled(n, asked, CLOSED));
    if (needs.length === all.needs.length && wentAhead.length === all.wentAhead.length) return all;
    return { ...all, needs, wentAhead, counts: { ...all.counts, needsYou: needs.length } };
  }, [hubs, list, seen, w, asked, gone, posts, scope, scope ? groups : null, scope ? day : 0]);
};

/** Where a question on this computer's lines no longer waits on you, and
 *  where it is closed for good. A question only moves forward, so what the
 *  line heard since the Floor was read is the newer word. */
const NOT_WAITING: ReadonlySet<LineAsked> = new Set(["answered", "dismissed", "withdrawn", "lapsed"]);
const CLOSED: ReadonlySet<LineAsked> = new Set(["answered", "dismissed", "withdrawn"]);

const lineSettled = (n: { id: string; local: boolean; machine?: string }, asked: Readonly<Record<string, LineAsked>>, done: ReadonlySet<LineAsked>): boolean => {
  if (!(n.local || n.machine) || !n.id.startsWith("line:")) return false;
  const a = asked[keyOf(n.local ? null : n.machine, n.id.slice("line:".length))];
  return !!a && done.has(a);
};

/** What's still waiting on the person, on every hub, oldest first. */
export const useNeeds = () => useMerged().needs;

/** How many needs wait on each sidebar item. */
export const useNeedCounts = (): Map<string, number> => {
  const needs = useNeeds();
  return useMemo(() => countsByItem(needs), [needs]);
};

/** The Plans board, from every hub's usage and what the person said: one
 *  card for each real account, and the hubs' places not matched to one. */
export const useBoard = (): Board => {
  const hubs = useFloor((s) => s.hubs);
  const list = useChat((s) => s.hubs);
  const accounts = useAccounts((s) => s.accounts);
  const ownKey = useAccounts((s) => s.ownPlanKey);
  const links = usePlansUi();
  const machines = useMemo(() => [...new Set(list.flatMap((h) => h.machine ?? []))], [list]);
  // Each machine's accounts, read once and followed.
  const [seen, setSeen] = useState(0);
  useEffect(() => {
    const offs = machines.map((m) => {
      const store = accountsOn(m);
      if (store.getState().supported === null) void store.getState().load();
      return store.subscribe((s, before) => s.accounts !== before.accounts && setSeen((n) => n + 1));
    });
    return () => offs.forEach((off) => off());
  }, [machines]);
  return useMemo(
    () =>
      board({
        sources: list.flatMap((h) => {
          const f = hubs[h.id];
          return f?.usage ? [{ hubId: h.id, label: h.label, local: h.local, machine: h.machine, usage: f.usage, offset: f.offset }] : [];
        }),
        accounts,
        ownKey: ownKey ? `claude:${ownKey}` : null,
        machineAccounts: (m) => accountsOn(m).getState().accounts,
        links,
      }),
    // `seen`: a machine's accounts changed.
    [hubs, list, accounts, ownKey, links, seen],
  );
};
