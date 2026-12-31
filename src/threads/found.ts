import { create, type StoreApi, type UseBoundStore } from "zustand";
import { searchDm, termsOf, type Match } from "../chat/search";
import { FEATURES, type HubAccount } from "../chat/types";
import { refusal } from "../hub/client";
import { pairedHub } from "../hub/net";
import { instant } from "../rooms/time";
import { markedExcerpt } from "../ui/marks";
import { refKey, WORDLESS, type Mark, type Origin, type ThreadRef, type ThreadRow } from "./list";
import { firstSummary } from "./summary";

// Searching threads, wherever Desk runs: what a hub's search answers, merged
// across hubs best match first, and the reading of each source a page at a
// time. Each app plans its own sources: its hubs, by what each offers.

/** Where a match is in its thread: the message it hangs on, a reply, or a
 *  message of a DM an older hub searched. */
export type FoundKind = "anchor" | "reply" | "message";

/** A message a search found: who said it, when, what it is to its thread,
 *  and the words around the match, with each match between U+E000 and U+E001
 *  where its hub marked them. */
export interface FoundMatch {
  id: string;
  who: string;
  /** Whether the person said it. */
  mine: boolean;
  at: string;
  kind: FoundKind;
  excerpt: string;
}

/** What each kind of match is, in words. */
export const MATCH_WORDS: Readonly<Record<FoundKind, string>> = { anchor: "message", reply: "reply", message: "message" };

/** What choosing a match opens: its thread in the view, or the DM an older
 *  hub searched, in main. */
export type FoundTarget = { kind: "thread"; ref: ThreadRef } | { kind: "dm"; hub: string; agent: string };

/** A thread a search found, with its matches, best first. `rank` is
 *  `ts_rank` on English vectors where its hub says it. */
export interface FoundThread {
  key: string;
  target: FoundTarget;
  /** The name its hub or the list gives it; null where neither does. */
  name: string | null;
  origin: Origin;
  where: string;
  mark: Mark | null;
  /** Whether the Threads list has it, so its mark is known. */
  listed: boolean;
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
/** How long a source has to answer before it's said not to. */
export const FOUND_DEADLINE_MS = 15_000;

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

const KINDS: Readonly<Record<string, FoundKind>> = {
  anchor: "anchor",
  reply: "reply",
};

const matchOf = (v: unknown, agent: string): FoundMatch | null => {
  const m = record(v);
  const id = text(m?.id);
  const at = text(m?.at);
  const who = record(m?.who);
  const mine = who?.kind === "you";
  return m && id && at && typeof m.excerpt === "string"
    ? {
        id,
        at,
        who: mine ? "You" : (text(who?.name) ?? agent),
        mine,
        kind: KINDS[String(m.kind)] ?? "reply",
        excerpt: markedExcerpt(m.mark, m.excerpt),
      }
    : null;
};

/** The agent of a hub's found threads, as the person knows it. */
export interface FoundOwner {
  agent: string;
  name: string;
  main: boolean;
}

/** A page of a source's search: its threads, where the next starts, and
 *  whether it held back more it can't page to. */
export interface FoundPage {
  threads: FoundThread[];
  next: string | null;
  capped?: boolean;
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
        name: text(t.name),
        ...WHERE_OF(owner),
        mark: null,
        listed: false,
        rank: typeof t.rank === "number" && Number.isFinite(t.rank) ? t.rank : null,
        at: matches[0]!.at,
        matches,
      },
    ];
  });
  return { threads, next: b?.more === true ? text(b.next) : null };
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
        listed: false,
        rank: null,
        at: matches[0]!.at,
        matches: matches.map((m) => ({
          id: m.id,
          who: m.from === "user" ? "You" : owner.name,
          mine: m.from === "user",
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

/** `page` read after `was`: a thread found on both, as an older hub's DM
 *  is, keeps its place with the page's matches after its own. */
export const appendPage = (was: readonly FoundThread[], page: readonly FoundThread[]): FoundThread[] => {
  const more = new Map(page.map((t) => [t.key, t]));
  const kept = was.map((t) => {
    const next = more.get(t.key);
    return next ? { ...t, matches: [...t.matches, ...next.matches.filter((m) => !t.matches.some((n) => n.id === m.id))] } : t;
  });
  const had = new Set(was.map((t) => t.key));
  return [...kept, ...page.filter((t) => !had.has(t.key))];
};

/** What found thread `t` is called: its name, else what its matches are
 *  about. */
export const foundName = (t: Pick<FoundThread, "name" | "matches">): string =>
  t.name ?? firstSummary(t.matches.map((m) => m.excerpt.replace(/[\uE000\uE001]/g, "")))?.short ?? WORDLESS;

/** What the list calls row `row`, where its words are known. */
const listedName = (row: ThreadRow): string | null => (row.reading || row.name === WORDLESS ? null : row.name);

/** Found threads with what the list knows of them: their mark, where they
 *  live and their name, as the list has it where it knows its words. */
export const withRows = (found: readonly FoundThread[], rows: ReadonlyMap<string, ThreadRow>): FoundThread[] =>
  found.map((f) => {
    const row = rows.get(f.key);
    return row
      ? {
          ...f,
          mark: row.mark,
          listed: true,
          origin: row.origin,
          where: row.where,
          name: listedName(row) ?? f.name,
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
export const keeps = (m: FoundMatch, f: FindFilters, after: string | null): boolean => (f.from === "anyone" || (f.from === "you") === m.mine) && (!after || instant(m.at) >= instant(after));

/** Found threads with only the matches `keeps` lets through. */
export const kept = (found: readonly FoundThread[], f: FindFilters, after: string | null): FoundThread[] =>
  found.flatMap((t) => {
    const matches = t.matches.filter((m) => keeps(m, f, after));
    return matches.length ? [{ ...t, matches, at: matches[0]!.at }] : [];
  });

/** "23 matches in 9 threads · best match first · 6 of them finished"; how
 *  many are finished only where the list knows every one. */
export const summaryOf = (found: readonly FoundThread[], more: boolean): string => {
  const matches = found.reduce((n, t) => n + t.matches.length, 0);
  const done = found.every((t) => t.listed) ? found.filter((t) => t.mark === "done").length : 0;
  const plus = more ? "+" : "";
  return [
    `${matches}${plus} match${matches === 1 && !more ? "" : "es"} in ${found.length}${plus} thread${found.length === 1 && !more ? "" : "s"}`,
    "best match first",
    done ? `${done} of them finished` : null,
  ]
    .filter(Boolean)
    .join(" · ");
};

/** Words a full-text search of English text leaves out: Postgres's
 *  `english` stop words. */
const STOP_WORDS = new Set(
  (
    "i me my myself we our ours ourselves you your yours yourself yourselves he him his himself she her hers herself it its itself they them their theirs themselves " +
    "what which who whom this that these those am is are was were be been being have has had having do does did doing a an the and but if or because as until while " +
    "of at by for with about against between into through during before after above below to from up down in out on off over under again further then once here there " +
    "when where why how all any both each few more most other some such no nor not only own same so than too very s t can will just don should now"
  ).split(" "),
);

/** `word` cut to its stem as plain English endings go: "limits",
 *  "limited" and "limiting" to "limit", but never "status" or "string". */
const stemOf = (word: string): string =>
  word.length >= 7 && word.endsWith("ing")
    ? word.slice(0, -3)
    : word.length >= 6 && word.endsWith("ed") && !word.endsWith("eed")
      ? word.slice(0, -2)
      : word.length >= 4 && /[^sui]s$/.test(word)
        ? word.slice(0, -1)
        : word;

/** The words of query `q` as a hub's full-text search reads them: phrases
 *  unquoted, the `-words` it excludes and stop words left out, each cut to
 *  its stem, so what the hub matched by a stem is marked; longest first. */
export const findTerms = (q: string): string[] => {
  const words = q
    .replace(/(^|\s)-("[^"]*"?|\S+)/g, " ")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const kept = words.filter((w) => !STOP_WORDS.has(w));
  return termsOf((kept.length ? kept : words).map(stemOf).join(" "));
};

/** Whether query `q` asks for any of its words (`or` between them) rather
 *  than every one. */
export const anyOf = (q: string): boolean => /(^|\s)or(\s|$)/i.test(q.replace(/"[^"]*"/g, " "));

/** `p`, or a refusal once `ms` pass without its answer. */
export const withDeadline = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("No answer in time.")), ms);
    p.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/** One place a search reads from. */
export type SourceKind = "threads" | "rooms" | "dm";

export interface FoundSource {
  kind: SourceKind;
  /** The hub it is, by its label, for saying it didn't answer. */
  label: string;
  /** Reading its first page, its next one, read, or not answering. */
  state: "loading" | "more" | "ready" | "failed";
  threads: FoundThread[];
  /** Where its next page starts; null when it has no more. */
  next: string | null;
  /** Whether it held back more than it can page to. */
  capped: boolean;
}

/** What a search asks every source for. */
export interface FindAsk {
  q: string;
  filters: FindFilters;
  /** The thread open, for `within: "open"`. */
  open: ThreadRef | null;
  now: number;
}

/** Hub `hub`'s threads searched for `ask`, from `cursor`: where `owners` is
 *  one agent, that agent's alone, which an older hub that doesn't know
 *  `agent` leaves to `parseFound`. */
export const searchHubThreads = async (hub: HubAccount, ask: FindAsk, owners: ReadonlyMap<string, FoundOwner>, cursor: string | null): Promise<FoundPage> => {
  const params = new URLSearchParams({ q: ask.q, limit: String(FOUND_PAGE) });
  if (owners.size === 1) params.set("agent", [...owners.keys()][0]!);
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

/** One source's read of a page, from where the last ended. */
export interface FindRead {
  key: string;
  kind: SourceKind;
  label: string;
  read: (cursor: string | null) => Promise<FoundPage>;
}

/** What each source reads, and the hubs searched as older ones. */
export interface FindPlan {
  reads: FindRead[];
  older: string[];
}

const unanswered = (): Promise<FoundPage> => Promise.reject(new Error("Its hub hasn't said what it can do."));

/** Where `ask` is read on `hub`, as its `features` let it: its threads at
 *  once, else each DM of `owners` alone, as an older hub's are. A hub that
 *  hasn't said what it can do, or whose agents couldn't be read
 *  (`unreachable`), is a source that doesn't answer. With `within: "open"`
 *  only the open thread's hub is read. */
export const hubPlan = (hub: HubAccount, features: ReadonlySet<string> | undefined, owners: ReadonlyMap<string, FoundOwner>, unreachable: boolean, ask: FindAsk): FindPlan => {
  const open = ask.filters.within === "open" ? ask.open : null;
  if (open && (open.kind !== "dm" || open.hub !== hub.id)) return { reads: [], older: [] };
  if (!features || (!owners.size && unreachable)) return { reads: [{ key: `threads:${hub.id}`, kind: "threads", label: hub.label, read: unanswered }], older: [] };
  if (!owners.size) return { reads: [], older: [] };
  if (features.has(FEATURES.threadsSearch)) {
    const only = open?.kind === "dm" ? new Map([...owners].filter(([id]) => id === open.agent)) : owners;
    return { reads: [{ key: `threads:${hub.id}`, kind: "threads", label: hub.label, read: (cursor) => searchHubThreads(hub, ask, only, cursor) }], older: [] };
  }
  if (!features.has(FEATURES.search)) return { reads: [], older: [] };
  if (open) return { reads: [], older: [hub.label] };
  const after = afterOf(ask.filters.when, ask.now);
  return {
    older: [hub.label],
    reads: [...owners.values()].map((owner) => ({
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
    })),
  };
};

/** Plans as one. */
export const joinPlans = (plans: readonly FindPlan[]): FindPlan => ({ reads: plans.flatMap((p) => p.reads), older: plans.flatMap((p) => p.older) });

export interface FindState {
  /** What's typed in the search field. */
  text: string;
  filters: FindFilters;
  /** The words the sources were last asked for; null before any ask. */
  ran: string | null;
  /** The agent whose threads alone the sources were last asked for; null
   *  where a search keeps to none. */
  scope: string | null;
  sources: Record<string, FoundSource>;
  /** Hubs searched as older hubs are: each DM's own messages only. */
  older: string[];
  /** Counts each search started, so an answer to an older one is dropped. */
  asked: number;
}

/** A search's state, and what changes it. */
export interface Finder {
  use: UseBoundStore<StoreApi<FindState>>;
  setText: (text: string) => void;
  setFilters: (f: Partial<FindFilters>) => void;
  clear: () => void;
  /** Searches every source of `plan` for `q` afresh, for agent `scope`'s
   *  threads alone where it names one. */
  run: (q: string, plan: FindPlan, scope?: string) => void;
  /** Reads the next page of each source that has more. */
  more: () => void;
}

const NOTHING_ASKED = { ran: null, scope: null, sources: {}, older: [] } satisfies Partial<FindState>;

export const finder = (): Finder => {
  const use = create<FindState>(() => ({ text: "", filters: NO_FILTERS, ...NOTHING_ASKED, asked: 0 }));
  let reads = new Map<string, FindRead>();
  const put = (asked: number, key: string, f: (was: FoundSource | undefined) => FoundSource): void =>
    use.setState((s) => (s.asked === asked ? { sources: { ...s.sources, [key]: f(s.sources[key]) } } : s));
  const readSource = async (asked: number, r: FindRead, cursor: string | null): Promise<void> => {
    try {
      const page = await withDeadline(r.read(cursor), FOUND_DEADLINE_MS);
      put(asked, r.key, (was) => ({
        kind: r.kind,
        label: r.label,
        state: "ready",
        threads: appendPage(cursor ? (was?.threads ?? []) : [], page.threads),
        next: page.next,
        capped: !!page.capped,
      }));
    } catch {
      put(asked, r.key, (was) => ({ kind: r.kind, label: r.label, state: "failed", threads: was?.threads ?? [], next: null, capped: false }));
    }
  };
  return {
    use,
    setText: (text) => use.setState((s) => (text.trim() ? { text } : { text, ...NOTHING_ASKED, asked: s.asked + 1 })),
    setFilters: (f) => use.setState((s) => ({ filters: { ...s.filters, ...f } })),
    clear: () => use.setState((s) => ({ text: "", filters: NO_FILTERS, ...NOTHING_ASKED, asked: s.asked + 1 })),
    run: (q, plan, scope) => {
      const asked = use.getState().asked + 1;
      reads = new Map(plan.reads.map((r) => [r.key, r]));
      use.setState({
        asked,
        ran: q,
        scope: scope ?? null,
        older: plan.older,
        sources: Object.fromEntries(plan.reads.map((r) => [r.key, { kind: r.kind, label: r.label, state: "loading", threads: [], next: null, capped: false } satisfies FoundSource])),
      });
      for (const r of plan.reads) void readSource(asked, r, null);
    },
    more: () => {
      const { asked, sources } = use.getState();
      for (const [key, s] of Object.entries(sources)) {
        const r = reads.get(key);
        if (r && s.next && s.state === "ready") {
          put(asked, key, (was) => ({ ...was!, state: "more" }));
          void readSource(asked, r, s.next);
        }
      }
    },
  };
};

/** What the results show: every source's threads merged; whether more
 *  remain, can be read, or are still coming; and the sources that didn't
 *  answer at all, or stopped partway. */
export interface Found {
  threads: FoundThread[];
  more: boolean;
  next: boolean;
  loading: boolean;
  paging: boolean;
  answered: boolean;
  failed: string[];
  stopped: string[];
}

/** How a source that didn't answer is named. */
const sourceName = (s: FoundSource): string => (s.kind === "rooms" ? `${s.label}’s rooms` : s.label);

export const foundOf = (sources: Readonly<Record<string, FoundSource>>, rows: ReadonlyMap<string, ThreadRow>, filters: FindFilters): Found => {
  const all = Object.values(sources);
  const failed = all.filter((s) => s.state === "failed");
  return {
    threads: withRows(mergeFound(all.map((s) => s.threads)), rows).filter((t) => filters.finished || t.mark !== "done"),
    more: all.some((s) => s.next !== null || s.capped),
    next: all.some((s) => s.next !== null),
    loading: all.some((s) => s.state === "loading"),
    paging: all.some((s) => s.state === "more"),
    answered: all.some((s) => s.state === "ready" || s.state === "more"),
    failed: [...new Set(failed.filter((s) => !s.threads.length).map(sourceName))],
    stopped: [...new Set(failed.filter((s) => s.threads.length).map(sourceName))],
  };
};
