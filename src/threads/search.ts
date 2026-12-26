import { create } from "zustand";
import { searchDm, type Match } from "../chat/search";
import { useChat } from "../chat/store";
import { agentKey, FEATURES, type Agent, type HubAccount } from "../chat/types";
import { refusal } from "../hub/client";
import { pairedHub } from "../hub/net";
import { useDesk } from "../hub/store";
import type { SearchHit } from "../hub/types";
import { authorOf } from "../rooms/names";
import { instant } from "../rooms/time";
import { refKey, type Mark, type Origin, type ThreadRef, type ThreadRow } from "./list";

// Searching every thread (DW-1231): each agent hub with `desk.threads_search`
// searches its threads and the messages they hang on, this computer's hub
// its room threads, and an older hub each DM's own messages; the results,
// grouped by thread, are merged into one list, best match first.

/** Where a match is in its thread: the message it hangs on, a reply, or a
 *  message of a DM an older hub searched. */
export type FoundKind = "anchor" | "reply" | "message";

/** A message a search found: who said it, when, what it is to its thread,
 *  and the words around the match (a room's with each match between U+E000
 *  and U+E001). */
export interface FoundMatch {
  id: string;
  who: string;
  at: string;
  kind: FoundKind;
  excerpt: string;
}

/** What choosing a match opens: its thread in the view, or the DM an older
 *  hub searched, in main. */
export type FoundTarget = { kind: "thread"; ref: ThreadRef } | { kind: "dm"; hub: string; agent: string };

/** A thread a search found, with its matches, best first. `rank` is
 *  `ts_rank` on English vectors where its hub says it. */
export interface FoundThread {
  key: string;
  target: FoundTarget;
  name: string;
  origin: Origin;
  where: string;
  mark: Mark | null;
  rank: number | null;
  /** When its best match was said. */
  at: string;
  matches: FoundMatch[];
}

/** The filters under the search field. */
export interface FindFilters {
  /** Every thread, or only the one open. */
  within: "all" | "open";
  from: "anyone" | "you" | "agent";
  when: "any" | "day" | "week" | "month";
  /** Finished threads too. */
  finished: boolean;
}

export const NO_FILTERS: FindFilters = {
  within: "all",
  from: "anyone",
  when: "any",
  finished: true,
};

/** How many threads one ask of a hub reads. */
export const FOUND_PAGE = 50;
/** How many room thread replies one ask of this computer's hub reads. */
export const ROOM_FOUND = 100;

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

const KINDS: Readonly<Record<string, FoundKind>> = {
  anchor: "anchor",
  reply: "reply",
};

/** Who said a match, as a hub's speaker says it. */
const speakerName = (v: unknown, agent: string): string => {
  const s = record(v);
  return s?.kind === "you" ? "You" : (text(s?.name) ?? agent);
};

const matchOf = (v: unknown, agent: string): FoundMatch | null => {
  const m = record(v);
  const id = text(m?.id);
  const at = text(m?.at);
  return m && id && at && typeof m.excerpt === "string"
    ? {
        id,
        at,
        who: speakerName(m.who, agent),
        kind: KINDS[String(m.kind)] ?? "reply",
        excerpt: m.excerpt,
      }
    : null;
};

/** The agent of a hub's found threads, as the person knows it. */
export interface FoundOwner {
  agent: string;
  name: string;
  main: boolean;
}

/** A page of a hub's thread search: its threads, and where the next starts. */
export interface FoundPage {
  threads: FoundThread[];
  next: string | null;
}

const WHERE_OF = (owner: FoundOwner): { origin: Origin; where: string } => (owner.main ? { origin: "main", where: "Main" } : { origin: "dm", where: `${owner.name}’s DM` });

/** Hub `hub`'s answer to a thread search, its agents known by `owners`.
 *  A thread of an agent it doesn't know, or with no match, is left out. */
export const parseFound = (body: unknown, hub: string, owners: ReadonlyMap<string, FoundOwner>): FoundPage => {
  const b = record(body);
  const threads = (Array.isArray(b?.threads) ? b.threads : []).flatMap((v): FoundThread[] => {
    const t = record(v);
    const owner = owners.get(String(t?.agent));
    const parent = text(t?.parent);
    if (!t || !owner || !parent) return [];
    const matches = (Array.isArray(t.matches) ? t.matches : []).flatMap((m) => matchOf(m, owner.name) ?? []);
    if (!matches.length) return [];
    const ref: ThreadRef = { kind: "dm", hub, agent: owner.agent, parent };
    return [
      {
        key: refKey(ref),
        target: { kind: "thread", ref },
        name: text(t.name) ?? "A thread",
        ...WHERE_OF(owner),
        mark: null,
        rank: typeof t.rank === "number" && Number.isFinite(t.rank) ? t.rank : null,
        at: matches[0]!.at,
        matches,
      },
    ];
  });
  return { threads, next: b?.more === true ? text(b.next) : null };
};

/** Room hits grouped by the thread each is in, in the order the hub ranked
 *  them; a thread is named by `nameOf` and found where `roomName` says. */
export const roomFound = (hits: readonly SearchHit[], authorName: (key: string) => string, nameOf: (room: string, thread: string) => string, roomName: (room: string) => string): FoundThread[] => {
  const by = new Map<string, FoundThread>();
  for (const h of hits) {
    const thread = h.message.threadId;
    if (!thread) continue;
    const ref: ThreadRef = { kind: "room", room: h.roomId, thread };
    const key = refKey(ref);
    const match: FoundMatch = {
      id: h.message.id,
      who: authorName(h.message.author),
      at: h.message.createdAt,
      kind: "reply",
      excerpt: h.snippet || h.message.content,
    };
    const was = by.get(key);
    if (was) was.matches.push(match);
    else {
      const rank = (h as SearchHit & { rank?: unknown }).rank;
      by.set(key, {
        key,
        target: { kind: "thread", ref },
        name: nameOf(h.roomId, thread),
        origin: "room",
        where: `Room ${roomName(h.roomId)}`,
        mark: null,
        rank: typeof rank === "number" && Number.isFinite(rank) ? rank : null,
        at: match.at,
        matches: [match],
      });
    }
  }
  return [...by.values()];
};

/** An older hub's matches in agent `owner`'s DM, newest first, as one group
 *  that opens the DM. */
export const dmFound = (matches: readonly Match[], hub: string, owner: FoundOwner): FoundThread | null =>
  matches.length
    ? {
        key: `dm:${hub}/${owner.agent}`,
        target: { kind: "dm", hub, agent: owner.agent },
        name: owner.main ? "Main" : `Your DM with ${owner.name}`,
        ...WHERE_OF(owner),
        mark: null,
        rank: null,
        at: matches[0]!.at,
        matches: matches.map((m) => ({
          id: m.id,
          who: m.from === "user" ? "You" : owner.name,
          at: m.at,
          kind: "message",
          excerpt: m.excerpt,
        })),
      }
    : null;

/** Whether found thread `a` comes before `b`: by rank when both have one,
 *  else by newest best match. */
const before = (a: FoundThread, b: FoundThread): boolean => (a.rank !== null && b.rank !== null && a.rank !== b.rank ? a.rank > b.rank : instant(a.at) > instant(b.at));

/** Every source's found threads as one list, each source's in its own order
 *  (best first), the heads compared by `before`; a thread found twice is
 *  kept once, where it first comes. */
export const mergeFound = (lists: readonly (readonly FoundThread[])[]): FoundThread[] => {
  const at = lists.map(() => 0);
  const out: FoundThread[] = [];
  const seen = new Set<string>();
  for (;;) {
    let pick = -1;
    lists.forEach((l, i) => {
      const head = l[at[i]!];
      if (head && (pick < 0 || before(head, lists[pick]![at[pick]!]!))) pick = i;
    });
    if (pick < 0) return out;
    const head = lists[pick]![at[pick]!]!;
    at[pick]!++;
    if (!seen.has(head.key)) {
      seen.add(head.key);
      out.push(head);
    }
  }
};

/** Found threads with what the list knows of them: their mark, where they
 *  live and their name where the search had none. */
export const withRows = (found: readonly FoundThread[], rows: ReadonlyMap<string, ThreadRow>): FoundThread[] =>
  found.map((f) => {
    const row = rows.get(f.key);
    return row
      ? {
          ...f,
          mark: row.mark,
          origin: row.origin,
          where: row.where,
          name: f.target.kind === "thread" && f.name === "A thread" ? row.name : f.name,
        }
      : f;
  });

const DAY_MS = 86_400_000;
const SINCE: Readonly<Record<FindFilters["when"], number | null>> = {
  any: null,
  day: DAY_MS,
  week: 7 * DAY_MS,
  month: 30 * DAY_MS,
};

/** The earliest a match may have been said, as RFC 3339, or null. */
export const afterOf = (when: FindFilters["when"], now: number): string | null => {
  const span = SINCE[when];
  return span === null ? null : new Date(now - span).toISOString();
};

/** Whether `m` passes what a source couldn't filter itself: who said it and
 *  when. */
export const keeps = (m: FoundMatch, f: FindFilters, after: string | null): boolean => (f.from === "anyone" || (f.from === "you") === (m.who === "You")) && (!after || instant(m.at) >= instant(after));

/** Found threads with only the matches `keeps` lets through. */
export const kept = (found: readonly FoundThread[], f: FindFilters, after: string | null): FoundThread[] =>
  found.flatMap((t) => {
    const matches = t.matches.filter((m) => keeps(m, f, after));
    return matches.length ? [{ ...t, matches, at: matches[0]!.at }] : [];
  });

/** "23 matches in 9 threads · best match first · 6 of them finished". */
export const summaryOf = (found: readonly FoundThread[], more: boolean): string => {
  const matches = found.reduce((n, t) => n + t.matches.length, 0);
  const done = found.filter((t) => t.mark === "done").length;
  const plus = more ? "+" : "";
  return [
    `${matches}${plus} match${matches === 1 && !more ? "" : "es"} in ${found.length}${plus} thread${found.length === 1 && !more ? "" : "s"}`,
    "best match first",
    done ? `${done} of them finished` : null,
  ]
    .filter(Boolean)
    .join(" · ");
};

/** One place a search reads from. */
export type SourceKind = "threads" | "rooms" | "dm";

export interface FoundSource {
  kind: SourceKind;
  /** The hub it is, by its label, for saying it didn't answer. */
  label: string;
  state: "loading" | "ready" | "failed";
  threads: FoundThread[];
  /** Where its next page starts; null when it has no more. */
  next: string | null;
}

interface FindState {
  /** What's typed in the view's search field. */
  text: string;
  filters: FindFilters;
  sources: Record<string, FoundSource>;
  /** Hubs searched as older hubs are: each DM's own messages only. */
  older: string[];
  /** Counts each search started, so an answer to an older one is dropped. */
  asked: number;
}

export const useThreadFind = create<FindState>(() => ({
  text: "",
  filters: NO_FILTERS,
  sources: {},
  older: [],
  asked: 0,
}));

export const setFindText = (text: string): void => useThreadFind.setState({ text });
export const setFindFilters = (f: Partial<FindFilters>): void => useThreadFind.setState((s) => ({ filters: { ...s.filters, ...f } }));
export const clearFind = (): void =>
  useThreadFind.setState((s) => ({
    text: "",
    filters: NO_FILTERS,
    sources: {},
    older: [],
    asked: s.asked + 1,
  }));

/** What a search asks every source for. */
export interface FindAsk {
  q: string;
  filters: FindFilters;
  /** The thread open, for `within: "open"`. */
  open: ThreadRef | null;
  now: number;
}

const owned = (roster: readonly Agent[], hub: string): Map<string, FoundOwner> => new Map(roster.filter((a) => a.hubId === hub).map((a) => [a.id, { agent: a.id, name: a.name, main: a.isDefault }]));

/** Hub `hub`'s threads searched for `ask`, from `cursor`. */
export const searchHubThreads = async (hub: HubAccount, ask: FindAsk, owners: ReadonlyMap<string, FoundOwner>, cursor: string | null): Promise<FoundPage> => {
  const params = new URLSearchParams({ q: ask.q, limit: String(FOUND_PAGE) });
  if (ask.filters.from !== "anyone") params.set("from", ask.filters.from);
  if (ask.open?.kind === "dm" && ask.filters.within === "open") params.set("in", ask.open.parent);
  const after = afterOf(ask.filters.when, ask.now);
  if (after) params.set("after", after);
  if (!ask.filters.finished) params.set("finished", "false");
  if (cursor) params.set("cursor", cursor);
  const res = await pairedHub(hub).fetch("GET", `/api/desk/threads/search?${params}`);
  if (!res.ok) throw await refusal(res);
  return parseFound(await res.json(), hub.id, owners);
};

/** What each source reads, and the hubs searched as older ones. */
interface Plan {
  reads: {
    key: string;
    kind: SourceKind;
    label: string;
    read: (cursor: string | null) => Promise<FoundPage>;
  }[];
  older: string[];
}

/** Where `ask` is read: each agent hub, as its features let it, and this
 *  computer's rooms. Only the open thread's source with `within: "open"`. */
const planOf = (ask: FindAsk): Plan => {
  const { hubs, roster, hubFeatures } = useChat.getState();
  const desk = useDesk.getState();
  const open = ask.filters.within === "open" ? ask.open : null;
  const after = afterOf(ask.filters.when, ask.now);
  const reads: Plan["reads"] = [];
  const older: string[] = [];
  for (const hub of hubs) {
    const features = hubFeatures[hub.id];
    const owners = owned(roster, hub.id);
    if (!features || !owners.size || (open && (open.kind !== "dm" || open.hub !== hub.id))) continue;
    if (features.has(FEATURES.threadsSearch)) {
      const only = open?.kind === "dm" ? new Map([...owners].filter(([id]) => id === open.agent)) : owners;
      reads.push({
        key: `threads:${hub.id}`,
        kind: "threads",
        label: hub.label,
        read: (cursor) => searchHubThreads(hub, ask, only, cursor),
      });
      continue;
    }
    if (!features.has(FEATURES.search) || open) continue;
    older.push(hub.label);
    for (const owner of owners.values()) {
      reads.push({
        key: `dm:${hub.id}/${owner.agent}`,
        kind: "dm",
        label: hub.label,
        read: async (cursor) => {
          const found = await searchDm(hub, owner.agent, ask.q, cursor ?? undefined);
          const group = dmFound(found.matches, hub.id, owner);
          return {
            threads: group ? kept([group], ask.filters, after) : [],
            next: found.more ? (found.matches.at(-1)?.id ?? null) : null,
          };
        },
      });
    }
  }
  const local = desk.hub;
  if (local && (!open || open.kind === "room")) {
    reads.push({
      key: "rooms",
      kind: "rooms",
      label: hubs.find((h) => h.local)?.label ?? "This computer",
      read: async () => {
        const hits = await local.search(
          {
            q: ask.q,
            has: [],
            inThread: true,
            ...(open?.kind === "room" ? { room: open.room } : {}),
            ...(after ? { after } : {}),
            ...(ask.filters.from === "you" ? { from: "you" } : {}),
          },
          ROOM_FOUND,
        );
        const { rooms, timelines } = useDesk.getState();
        const { roster: agents, hubs: accounts } = useChat.getState();
        const name = (room: string, thread: string) => {
          const parent = timelines[room]?.find((m) => m.id === thread);
          return parent
            ? (parent.content
                .split("\n")
                .find((l) => l.trim())
                ?.trim() ?? "A thread")
            : "A thread";
        };
        const found = roomFound(
          hits.filter((h) => open?.kind !== "room" || h.message.threadId === open.thread),
          (author) => authorOf(author, agents, accounts).name,
          name,
          (room) => rooms[room]?.name ?? "a room",
        );
        return { threads: kept(found, ask.filters, after), next: null };
      },
    });
  }
  return { reads, older };
};

const put = (asked: number, key: string, f: (was: FoundSource | undefined) => FoundSource): void =>
  useThreadFind.setState((s) => (s.asked === asked ? { sources: { ...s.sources, [key]: f(s.sources[key]) } } : s));

let reads = new Map<string, Plan["reads"][number]>();

/** Searches every source for `ask` afresh. */
export const runFind = (ask: FindAsk): void => {
  const plan = planOf(ask);
  const asked = useThreadFind.getState().asked + 1;
  reads = new Map(plan.reads.map((r) => [r.key, r]));
  useThreadFind.setState({
    asked,
    older: plan.older,
    sources: Object.fromEntries(
      plan.reads.map((r) => [
        r.key,
        {
          kind: r.kind,
          label: r.label,
          state: "loading",
          threads: [],
          next: null,
        } satisfies FoundSource,
      ]),
    ),
  });
  for (const r of plan.reads) void readSource(asked, r, null);
};

const readSource = async (asked: number, r: Plan["reads"][number], cursor: string | null): Promise<void> => {
  try {
    const page = await r.read(cursor);
    put(asked, r.key, (was) => ({
      kind: r.kind,
      label: r.label,
      state: "ready",
      threads: [...(cursor ? (was?.threads ?? []) : []), ...page.threads],
      next: page.next,
    }));
  } catch {
    put(asked, r.key, (was) => ({
      kind: r.kind,
      label: r.label,
      state: "failed",
      threads: was?.threads ?? [],
      next: null,
    }));
  }
};

/** Reads the next page of each source that has more. */
export const findMore = (): void => {
  const { asked, sources } = useThreadFind.getState();
  for (const [key, s] of Object.entries(sources)) {
    const r = reads.get(key);
    if (r && s.next && s.state === "ready") {
      put(asked, key, (was) => ({ ...was!, state: "loading" }));
      void readSource(asked, r, s.next);
    }
  }
};

/** What the results show: every source's threads merged, whether more
 *  remain or are still coming, and the hubs that didn't answer. */
export interface Found {
  threads: FoundThread[];
  more: boolean;
  loading: boolean;
  failed: string[];
}

export const foundOf = (sources: Readonly<Record<string, FoundSource>>, rows: ReadonlyMap<string, ThreadRow>, filters: FindFilters): Found => {
  const all = Object.values(sources);
  return {
    threads: withRows(mergeFound(all.map((s) => s.threads)), rows).filter((t) => filters.finished || t.mark !== "done"),
    more: all.some((s) => s.next !== null),
    loading: all.some((s) => s.state === "loading"),
    failed: [...new Set(all.filter((s) => s.state === "failed").map((s) => s.label))],
  };
};

/** The agent a found DM group opens, as the roster has it. */
export const agentOf = (hub: string, agent: string): string => agentKey({ hubId: hub, id: agent });
