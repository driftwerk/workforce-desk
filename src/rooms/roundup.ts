import type { Roundup, RoundupSectionKey, Said, SessionLink, Ticket } from "../hub/types";
import { groupOf, sessionItem, UNGROUPED, type Layout } from "../groups/model";

// What the roundup's card says of what it was sent: a short lead read out
// of words of any length and kind, and what it tells gathered by the piece
// of work it is about.

/** The most a lead says, in characters: about two lines of the card. */
export const LEAD_CHARS = 150;

const LINK = /!?\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const URL = /<?\bhttps?:\/\/([^\s/<>)\]]+)[^\s<>)\]]*>?/g;
/** What opens a line of a list, a heading or a quote. */
const MARKER = /^\s*(?:#{1,6}\s+|>\s?|[-*+•]\s+(?:\[[ xX]\]\s+)?|\d{1,3}[.)]\s+)+/;
const FENCE = /^\s*(?:```|~~~)/;
const RULE = /^\s*(?:[-*_]\s*){3,}$/;

/** What parts a table's head from its rows. */
const TABLE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** `lines` with those of tables left empty, which read as nothing in plain
 *  words. */
const untabled = (lines: readonly string[]): string[] => {
  const out = [...lines];
  lines.forEach((l, i) => {
    if (!l.includes("|") || !TABLE.test(l) || !lines[i - 1]?.includes("|")) return;
    out[i - 1] = "";
    for (let n = i; lines[n]?.includes("|"); n++) out[n] = "";
  });
  return out;
};

const unmarked = (text: string): string =>
  text
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/(\*{1,3}|~~)(?=\S)([\s\S]*?\S)\1/g, "$2")
    // An underscore marks only at a word's edge: snake_case keeps its own.
    .replace(/(^|[^\w])(_{1,3})(?=\S)([\s\S]*?\S)\2(?!\w)/g, "$1$3")
    // One left open, where the words were cut before it closed.
    .replace(/\*\*|~~|`/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!~>|])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/** `md` as one line of plain words: a link by its name, a bare address by
 *  its site. */
export const plainWords = (md: string): string =>
  unmarked(
    untabled(md.split("\n"))
      .filter((l) => !FENCE.test(l) && !RULE.test(l))
      .map((l) => l.replace(MARKER, ""))
      .join(" ")
      .replace(LINK, "$1")
      .replace(URL, "$1"),
  );

/** Whether plain words would leave out where something in `md` goes. */
export const hasLink = (md: string): boolean => md.search(LINK) >= 0 || md.search(URL) >= 0;

/** The first paragraph, heading or list item of `md` that says something,
 *  and what follows it. */
const firstBlock = (md: string): [string, string] => {
  const lines = md.split("\n");
  const said = untabled(lines);
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const line = said[i]!;
    if (FENCE.test(line)) fenced = !fenced;
    else if (!fenced && !RULE.test(line) && plainWords(line)) {
      let end = i + 1;
      if (!/^\s*#/.test(line)) while (end < lines.length && said[end]!.trim() && !MARKER.test(said[end]!) && !FENCE.test(said[end]!)) end++;
      return [lines.slice(i, end).join("\n"), [...lines.slice(0, i), ...lines.slice(end)].join("\n").trim()];
    }
  }
  return ["", md];
};

/** As many whole sentences of `text` as fit in `max`; its first cut at a
 *  word when even that is longer. */
const opening = (text: string, max: number): string => {
  if (text.length <= max) return text;
  let end = 0;
  for (const m of text.matchAll(/[.?!]["”’')\]]*(?=\s+["“‘'([]?[\p{Lu}\d])/gu)) {
    const at = m.index + m[0].length;
    // "1." or "No." ends no sentence.
    if (at < 12) continue;
    if (at > max) break;
    end = at;
  }
  if (end) return text.slice(0, end);
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/, "")}…`;
};

/** Words in two parts: a short lead in plain words, and, where the lead
 *  leaves anything out (more words, or where a link goes), the markdown
 *  that says it. */
export function leadOf(md: string, max = LEAD_CHARS): { lead: string; more: string | null } {
  const text = md.trim();
  const [first, after] = firstBlock(text);
  const words = plainWords(first);
  // Nothing in it but code or marks: named, with all of it behind.
  if (!words) return { lead: text ? "Details" : "", more: text || null };
  const lead = opening(words, max);
  if (lead !== words || hasLink(first)) return { lead, more: text };
  return { lead, more: after || null };
}

/** `text` without `name` leading it, as it reads under that name: "Search
 *  index finished a turn" under "Search index" says "Finished a turn". */
export const unnamed = (text: string, name: string): string => {
  const rest = text.startsWith(`${name} `) ? text.slice(name.length + 1).trimStart() : text;
  return rest && rest.charAt(0).toUpperCase() + rest.slice(1);
};

// ── By piece of work ──────────────────────────────────────────────────────

/** The piece of work something is about. */
export interface Work {
  key: string;
  name: string;
  /** Its ticket's key, where it is a ticket's. */
  ticket?: string | null;
}

export type WorkOf = (session: Pick<SessionLink, "sessionId" | "name"> | null | undefined) => Work;

const OTHER: Work = { key: "other", name: "Everything else" };

/** Each session's ticket, finished ones too: the one given to it before one
 *  only linked to it, an open one before a finished one, then the newest. */
const ticketsBySession = (tickets: Readonly<Record<string, Ticket>>): Map<string, Ticket> => {
  const found = new Map<string, { ticket: Ticket; weight: number }>();
  for (const t of Object.values(tickets).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    if (t.state === "dropped") continue;
    const put = (session: string, given: boolean) => {
      const weight = (t.state === "done" ? 0 : 2) + (given ? 1 : 0);
      if (weight > (found.get(session)?.weight ?? -1)) found.set(session, { ticket: t, weight });
    };
    if (t.assignee?.kind === "session") put(t.assignee.id, true);
    for (const l of t.links) if (l.kind === "session") put(l.session, false);
  }
  return new Map([...found].map(([id, f]) => [id, f.ticket]));
};

/** How the pieces of work of a roundup that tells of `sessions` are told
 *  apart: by the sidebar group a session is in, else its ticket, else the
 *  session itself. One group that holds them all (a group's own boss)
 *  tells nothing apart, so its sessions do. */
export function workOf(sessions: readonly string[], layout: Layout, tickets: Readonly<Record<string, Ticket>>): WorkOf {
  const groupId = (id: string) => groupOf(layout, sessionItem(id));
  const groups = new Set(sessions.map(groupId));
  const apart = groups.size > 1;
  const names = new Map(layout.groups.map((g) => [g.id, g.name]));
  const bySession = ticketsBySession(tickets);
  return (session) => {
    if (!session) return OTHER;
    const group = groupId(session.sessionId);
    if (apart && group !== UNGROUPED) return { key: `group:${group}`, name: names.get(group) ?? session.name };
    const ticket = bySession.get(session.sessionId);
    if (ticket) return { key: `ticket:${ticket.id}`, name: plainWords(ticket.title) || session.name, ticket: ticket.key };
    return { key: `session:${session.sessionId}`, name: session.name };
  };
}

export interface Gathered<T> {
  work: Work;
  items: T[];
}

/** `items` by the piece of work each is about, in the order each piece
 *  first comes, what is about none last; called `alone` when there is
 *  nothing else for it to be apart from. */
export function gather<T>(items: readonly T[], of: (item: T) => Work, alone = OTHER.name): Gathered<T>[] {
  const found = new Map<string, Gathered<T>>();
  for (const item of items) {
    const work = of(item);
    const at = found.get(work.key);
    if (at) at.items.push(item);
    else found.set(work.key, { work, items: [item] });
  }
  const all = [...found.values()];
  if (all.length === 1 && all[0]!.work.key === OTHER.key) return [{ ...all[0]!, work: { ...OTHER, name: alone } }];
  return [...all.filter((g) => g.work.key !== OTHER.key), ...all.filter((g) => g.work.key === OTHER.key)];
}

export type Happening = Exclude<RoundupSectionKey, "decided">;

/** What happened, the most that matters first: a problem is never behind
 *  what went well. */
export const HAPPENED: readonly Happening[] = ["worthKnowing", "finished", "stillGoing"];

const COUNTED: Record<Happening, string> = { upToYou: "for you", worthKnowing: "to know about", finished: "finished", stillGoing: "in progress" };

/** What one line of each kind says it is. */
export const KIND: Record<Happening, string> = { upToYou: "Needs you", worthKnowing: "Worth knowing", finished: "Finished", stillGoing: "In progress" };

/** "1 to know about · 2 finished", of the kinds given. */
export const countsOf = (kinds: readonly Happening[]): string =>
  (["upToYou", ...HAPPENED] as const)
    .map((k) => [kinds.filter((x) => x === k).length, COUNTED[k]] as const)
    .filter(([n]) => n > 0)
    .map(([n, said]) => `${n} ${said}`)
    .join(" · ");

export const linesOf = (r: Roundup, key: RoundupSectionKey): readonly Said[] => r.sections.find((s) => s.key === key)?.lines ?? [];

/** The hub's one line for all that waits in Needs you, while needs-you is
 *  off: it counts for itself. */
export const IN_NEEDS_YOU = /^\d+ things? waits? on you · in Needs you$/;
