import { useEffect, useMemo, useRef, useState } from "react";
import { keyTest, STATE_TITLE } from "../board/board";
import { useBoard } from "../board/store";
import { searchDm } from "../chat/search";
import { offersOf, useChat } from "../chat/store";
import { agentKey, FEATURES } from "../chat/types";
import { ENGINE_TITLE } from "../engines/engines";
import { hasWords, matchName, wordsOf } from "../groups/matchName";
import { useMachineSessions } from "../groups/machines";
import { groupOf, sessionItem, UNGROUPED } from "../groups/model";
import { useSessionNames } from "../groups/names";
import { useLayout } from "../groups/store";
import type { DeskHub } from "../hub/client";
import { useMachines } from "../hub/engines";
import { LOCAL, sessionKey, splitKey } from "../hub/machines";
import { useDesk } from "../hub/store";
import type { MemoryHit, MemorySearch, Session, Ticket } from "../hub/types";
import { nameOfMachine } from "../machines/words";
import { instant } from "../rooms/time";
import { FOUND_DEADLINE_MS, foundName, NO_FILTERS, searchHubThreads, withDeadline, type FoundOwner, type FoundThread } from "../threads/found";
import { plainError } from "../ui/plainError";
import { DEBOUNCE_MS, MIN_QUERY, SEARCH_LIMIT, whenOf, type MemoryFilters } from "./search";

// ⌘K's search (DW-1389): one question asked of every place Desk keeps
// things, each on its own, so one that fails or is slow hides none of the
// others. What a thing is called comes before what is said in it, and that
// before what is only near in meaning, which is always said to be.

/** How near a row is to what's typed, nearest first. */
export const NEAR = { named: 0, title: 1, text: 2, related: 3 } as const;
export type Near = (typeof NEAR)[keyof typeof NEAR];

interface RowBase {
  /** The same thing's key in every answer. */
  key: string;
  near: Near;
  /** When it was last said or changed: newer goes first. */
  at: string;
}

/** A thing found. Memory's hits are read in place; the rest say what they
 *  are (`line`) and what they're called or say (`text`), and open. */
export type Row =
  | (RowBase & { kind: "memory"; hit: MemoryHit })
  | (RowBase & { kind: "ticket"; id: string; line: string; text: string })
  /** `away`: the machine it is on, while Desk can't reach it there. */
  | (RowBase & { kind: "session"; session: string; away?: string; line: string; text: string })
  | (RowBase & { kind: "message"; agent: string; id: string; line: string; text: string })
  | (RowBase & { kind: "thread"; thread: FoundThread; line: string; text: string });

/** The most rows of each kind a search shows, the nearest: a short word
 *  starts a word of hundreds of tickets, and one said all day would fill the
 *  list with Desk's chat, which ⌘F there reads whole. Memory's are as many as
 *  were asked for. */
export const SHOWN: Readonly<Record<Row["kind"], number>> = { ticket: 20, session: 20, thread: 20, message: 5, memory: SEARCH_LIMIT };

const line = (...parts: (string | null | undefined | false)[]): string => parts.filter(Boolean).join(" · ");
const plain = (excerpt: string): string => excerpt.replace(/[\uE000\uE001]/g, "");

/** Nearest first, and newer first among the equally near; a ticket of the
 *  key typed goes before what is named after it. */
export const inOrder = (rows: readonly Row[]): Row[] => {
  const first = (r: Row) => (r.near === NEAR.named && r.kind !== "ticket" ? 1 : 0);
  return rows
    .map((r) => ({ r, at: instant(r.at) }))
    .sort((a, b) => a.r.near - b.r.near || first(a.r) - first(b.r) || (a.at === b.at ? 0 : a.at > b.at ? -1 : 1))
    .map(({ r }) => r);
};

/** Whether `name` has the ticket key `q` in it, whole: `VEL-88 sidebar`. */
const namesKey = (q: string, name: string): boolean => !!keyTest(q) && ` ${wordsOf(name).join(" ")} `.includes(` ${wordsOf(q).join(" ")} `);

/** Ticket `t` as an answer to `q`. `holds`: the hub found it, so its words
 *  are in it somewhere; otherwise only its key and title are looked at. A
 *  key typed is that key alone (ACM-8 isn't ACM-88). Otherwise the key's own
 *  words count beside the title's, whole, where the title has one too: a
 *  board's letters alone are every ticket of it. */
export const ticketRow = (q: string, t: Ticket, board: string | undefined, holds: boolean): Row | null => {
  const isKey = keyTest(q);
  const ofKey = wordsOf(t.key ?? "");
  const words = wordsOf(q);
  const titled = isKey ? namesKey(q, t.title) : words.some((w) => hasWords(w, t.title)) && words.every((w) => hasWords(w, t.title) || ofKey.includes(w));
  // A key the hub answered with a ticket of another, that isn't written in
  // it: a synced ticket's number on its own board, which is this one.
  const written = hasWords(q, `${t.key ?? ""} ${t.title} ${t.body}`);
  const named = isKey?.(t.key) || matchName(q, t.key ?? "") === "exact" || (holds && isKey && !written);
  const said = holds && (!isKey || namesKey(q, t.body));
  const near = named ? NEAR.named : titled ? NEAR.title : said ? NEAR.text : null;
  return near === null ? null : { kind: "ticket", key: `ticket:${t.id}`, id: t.id, near, at: t.updatedAt, line: line("Ticket", t.key, board, STATE_TITLE[t.state], whenOf(t.updatedAt)), text: t.title };
};

/** What memory answered, as rows. A hub that says whether a hit holds every
 *  word is believed; an older one's hits are judged by what they show. */
export const memoryRows = (q: string, found: MemorySearch): Row[] =>
  found.hits.map((hit, i) => ({
    kind: "memory",
    key: `memory:${hit.session}:${hit.kind}:${hit.at}:${i}`,
    near: (hit.words ?? (found.keywordOnly || hasWords(q, `${hit.ask} ${hit.answer}`))) ? NEAR.text : NEAR.related,
    at: hit.at,
    hit,
  }));

/** Found thread `t` as an answer to `q`. */
const threadRow = (q: string, t: FoundThread): Row => {
  const name = foundName(t);
  const said = plain(t.matches[0]!.excerpt);
  return {
    kind: "thread",
    key: `thread:${t.key}`,
    thread: t,
    near: t.name && hasWords(q, t.name) ? NEAR.title : NEAR.text,
    at: t.at,
    line: line("Thread", t.where, t.matches[0]!.who, whenOf(t.at)),
    text: t.name && t.name !== said ? `${name}: ${said}` : said,
  };
};

/** How long what was found before stays while the next question's answers
 *  come in. */
const GRACE_MS = 150;

/** Where a search reads, as the person is told of one that didn't answer. */
type Place = "memory" | "tickets" | "chat" | "threads";
const PLACE: Readonly<Record<Place, string>> = { memory: "What Desk remembers", tickets: "Tickets", chat: "Desk’s conversation", threads: "Threads" };

interface Answer {
  state: "asked" | "ready" | "failed";
  rows: Row[];
  why?: string;
  memory?: MemorySearch;
  /** It has more than it shows. */
  more?: boolean;
}

/** What each place searched is asked; one that can't be searched, or that
 *  the filters leave out, isn't there. A group is of sessions and what they
 *  said, and a kind of what Desk remembers: of the rest, only Desk's own
 *  conversations are of a kind (Conversations). */
const asksOf = (hub: DeskHub | null, q: string, { group, kind }: MemoryFilters): Partial<Record<Place, () => Promise<Omit<Answer, "state">>>> => {
  const asks: Partial<Record<Place, () => Promise<Omit<Answer, "state">>>> = {
    memory: async () => {
      if (!hub) throw new Error("Desk isn’t ready yet. Try again in a moment.");
      const memory = await hub.searchMemory({ q, group, kind, limit: SEARCH_LIMIT });
      return { rows: memoryRows(q, memory), memory };
    },
  };
  if (group) return asks;
  const board = useBoard.getState();
  if (!kind && hub && board.supported !== false)
    asks.tickets = async () => {
      const found = await hub.searchTickets(q);
      // The hub stops at twenty without saying there are more.
      return { more: found.length >= SHOWN.ticket, rows: found.flatMap((t) => ticketRow(q, t, board.boards[t.board]?.name, true) ?? []) };
    };
  if (kind && kind !== "exchanges") return asks;
  const chat = useChat.getState();
  const local = chat.hubs.find((h) => h.local);
  const agents = local ? chat.roster.filter((a) => a.hubId === local.id) : [];
  const main = agents.find((a) => a.isDefault);
  const offers = main ? offersOf(chat, main) : local && chat.hubFeatures[local.id];
  if (!local || !offers || (!agents.length && (!chat.rosterRead || chat.rosterErrors[local.id] !== undefined))) {
    asks.chat = asks.threads = () => Promise.reject(new Error("Desk isn’t ready yet. Try again in a moment."));
    return asks;
  }
  if (main && offers.has(FEATURES.search))
    asks.chat = async () => {
      const { matches, more } = await searchDm(local, main.id, q);
      return {
        more,
        rows: matches.map((m) => ({
          kind: "message",
          key: `message:${m.id}`,
          agent: agentKey(main),
          id: m.id,
          near: NEAR.text,
          at: m.at,
          line: line("Conversation", main.name, m.from === "user" ? "You" : main.name, whenOf(m.at)),
          text: plain(m.excerpt),
        })),
      };
    };
  if (agents.length && offers.has(FEATURES.threadsSearch)) {
    const owners = new Map<string, FoundOwner>(agents.map((a) => [a.id, { agent: a.id, name: a.name, main: a.isDefault }]));
    asks.threads = async () => {
      const { threads, next } = await searchHubThreads(local, { q, filters: NO_FILTERS, open: null, now: Date.now() }, owners, null);
      return { more: next !== null, rows: threads.map((t) => threadRow(q, t)) };
    };
  }
  return asks;
};

/** What the sessions and boards Desk already holds answer, at once. */
const useHeld = (q: string | null, { group, kind }: MemoryFilters): Row[] => {
  const sessions = useDesk((s) => s.sessions);
  const names = useSessionNames();
  const machines = useMachines((s) => s.machines);
  const engines = useDesk((s) => s.engines);
  const seen = useMachineSessions((s) => s.seen);
  const layout = useLayout();
  const tickets = useBoard((s) => s.tickets);
  const boards = useBoard((s) => s.boards);
  return useMemo(() => {
    if (!q || kind) return [];
    const isKey = keyTest(q) !== null;
    const named = (key: string, s: Pick<Session, "name" | "engine"> & Partial<Session>, away: boolean): Row[] => {
      const inGroup = groupOf(layout, sessionItem(key));
      if (group && inGroup !== group) return [];
      // By the name shown, or the one it had before you gave it that; a
      // ticket's key only whole, as tickets are.
      const name = names[key] ?? s.displayName ?? s.name;
      const match = (n: string) => (isKey && !namesKey(q, n) ? null : matchName(q, n));
      const how = match(name);
      if (!how && !match(s.name)) return [];
      const { machine } = splitKey(key);
      const at = s.updatedAt ?? "";
      return [
        {
          kind: "session",
          key: `session:${key}`,
          session: key,
          ...(away ? { away: nameOfMachine(machine, machines) } : {}),
          near: how && (how === "exact" || isKey) ? NEAR.named : NEAR.title,
          at,
          line: line(
            "Session",
            ENGINE_TITLE[s.engine],
            machine !== LOCAL && nameOfMachine(machine, machines),
            inGroup !== UNGROUPED && layout.groups.find((g) => g.id === inGroup)?.name,
            !how && `started as ${s.name}`,
            away ? "not connected" : s.state === "closed" && "closed",
            whenOf(at),
          ),
          text: name,
        },
      ];
    };
    // A machine's sessions while Desk can't reach it, as the sidebar keeps
    // them: as last seen.
    const away = Object.entries(seen).filter(([k]) => {
      const { machine } = splitKey(k);
      return !sessions[k] && !engines[machine]?.loaded && machines.some((m) => m.id === machine);
    });
    const held = [...Object.values(sessions).flatMap((s) => named(sessionKey(s), s, false)), ...away.flatMap(([k, s]) => named(k, s, true))];
    // The hub reads the newest tickets that hold the words; one whose
    // title does is found here however old it is.
    return group ? held : [...held, ...Object.values(tickets).flatMap((t) => ticketRow(q, t, boards[t.board]?.name, false) ?? [])];
  }, [q, group, kind, sessions, names, machines, engines, seen, layout, tickets, boards]);
};

/** Every row once, the nearer where two places found it: a message a thread
 *  hangs on, or that was said in one, is that thread's. At most `SHOWN` of
 *  each kind, and the kinds that had more. */
export const together = (rows: readonly Row[]): { rows: Row[]; cut: Row["kind"][] } => {
  const best = new Map<string, Row>();
  for (const r of rows) {
    const was = best.get(r.key);
    if (!was || r.near < was.near) best.set(r.key, r);
  }
  const threaded = new Set(rows.flatMap((r) => (r.kind === "thread" ? r.thread.matches.map((m) => m.id) : [])));
  const counts = new Map<Row["kind"], number>();
  const shown = inOrder([...best.values()]).filter((r) => {
    if (r.kind === "message" && threaded.has(r.id)) return false;
    const n = (counts.get(r.kind) ?? 0) + 1;
    counts.set(r.kind, n);
    return n <= SHOWN[r.kind];
  });
  return { rows: shown, cut: [...counts].flatMap(([kind, n]) => (n > SHOWN[kind] ? [kind] : [])) };
};

/** Each kind that can have more than is shown, as it's told. */
const MORE: Readonly<Record<Row["kind"], string>> = { ticket: "tickets", session: "sessions", message: "messages from your chat with Desk", thread: "threads", memory: "memories" };
const KIND_OF: Readonly<Record<Place, Row["kind"]>> = { memory: "memory", tickets: "ticket", chat: "message", threads: "thread" };

export interface Everything {
  /** What was last searched for; null before anything is. */
  ran: string | null;
  rows: Row[];
  /** Places not heard from yet. */
  waiting: string[];
  /** Places that didn't answer, each with why. */
  failed: { place: string; why: string }[];
  /** What memory says of its own search. */
  memory: MemorySearch | null;
  /** What there is more of than is shown. */
  more: string[];
}

interface Asked {
  q: string;
  filters: MemoryFilters;
  answers: Partial<Record<Place, Answer>>;
}

/** Searches everything as `q` is typed: once it stops for a moment, never
 *  for fewer than two characters, and only the latest question's answers
 *  count. */
export function useEverything(hub: DeskHub | null, q: string, filters: MemoryFilters): Everything {
  const [asked, setAsked] = useState<Asked | null>(null);
  const turn = useRef(0);
  const shown = useRef(false);
  shown.current = asked !== null;
  const query = q.trim();
  const { group, kind } = filters;
  useEffect(() => {
    const n = ++turn.current;
    if (query.length < MIN_QUERY) return setAsked(null);
    let grace: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      const places = Object.entries(asksOf(hub, query, { group, kind })) as [Place, () => Promise<Omit<Answer, "state">>][];
      // What the last question found stays until this one has every answer,
      // or a moment: the list changes once at each word, not at each place.
      let next: Asked = { q: query, filters: { group, kind }, answers: Object.fromEntries(places.map(([p]) => [p, { state: "asked", rows: [] }])) };
      let holding = true;
      const show = () => {
        holding = false;
        if (n === turn.current) setAsked(next);
      };
      if (shown.current) grace = setTimeout(show, GRACE_MS);
      else show();
      const put = (place: Place, answer: Answer) => {
        next = { ...next, answers: { ...next.answers, [place]: answer } };
        if (!holding || Object.values(next.answers).every((a) => a.state !== "asked")) show();
      };
      for (const [place, ask] of places)
        withDeadline(
          // Inside a promise, so one that throws at once fails alone too.
          Promise.resolve().then(ask),
          FOUND_DEADLINE_MS,
        ).then(
          (a) => put(place, { ...a, state: "ready" }),
          (e: unknown) => put(place, { state: "failed", rows: [], why: plainError(e) }),
        );
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      clearTimeout(grace);
      turn.current++;
    };
  }, [hub, query, group, kind]);
  const held = useHeld(asked?.q ?? null, asked?.filters ?? {});
  return useMemo(() => {
    const answers = Object.entries(asked?.answers ?? {}) as [Place, Answer][];
    const { rows, cut } = together([...held, ...answers.flatMap(([, a]) => a.rows)]);
    const more = new Set([...cut, ...answers.flatMap(([p, a]) => (a.more ? [KIND_OF[p]] : []))]);
    return {
      ran: asked?.q ?? null,
      rows,
      waiting: answers.flatMap(([p, a]) => (a.state === "asked" ? [PLACE[p]] : [])),
      failed: answers.flatMap(([p, a]) => (a.state === "failed" ? [{ place: PLACE[p], why: a.why ?? "" }] : [])),
      memory: asked?.answers.memory?.memory ?? null,
      more: [...more].map((k) => MORE[k]),
    };
  }, [asked, held]);
}
