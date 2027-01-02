import { AFTER, BEFORE, KEY, KEYS, linkProse } from "../board/ticketKeys";
import { ticketIndex } from "../board/store";
import { heldKey } from "../hub/machines";
import type { Session, Ticket } from "../hub/types";
import { parseSessionLink, sessionLink } from "../shell/hubLinks";
import { ticketLink } from "../shell/links";

// The tickets and sessions an agent's words mention, found in them as they
// are drawn: what is stored, copied or edited stays as written. Only what
// Desk has is linked, and only where one thing can be meant.

/** A session as it may be mentioned: its key, and each name it goes by. */
export interface NamedSession {
  key: string;
  id: string;
  names: readonly string[];
}

export interface Known {
  /** Each ticket's id by its key. */
  tickets: ReadonlyMap<string, string>;
  /** Each session's key by a name only it has. */
  sessions: ReadonlyMap<string, string>;
  /** The sessions named after each ticket ("ACM-12 Fix the login"), by its key. */
  namedAfter: ReadonlyMap<string, readonly string[]>;
  held: Readonly<Record<string, { id: string }>>;
  pattern: RegExp;
}

export type MentionPart = { kind: "text"; text: string } | { kind: "ticket"; text: string; id: string } | { kind: "session"; text: string; key: string };

const oneLine = (name: string): string => name.trim().replace(/\s+/g, " ");

/** What `read` makes of a store's `from`, the same object for as long as it
 *  says the same: what else changes there draws no message again. */
const steady = <S extends object, T>(read: (from: S) => T): ((from: S) => T) => {
  let last: { from: S; said: string; value: T } | null = null;
  return (from) => {
    if (last?.from === from) return last.value;
    const value = read(from);
    const said = JSON.stringify(value);
    last = { from, said, value: last?.said === said ? last.value : value };
    return last.value;
  };
};

/** Each ticket's key and id. */
export const keyedTickets = steady((tickets: Readonly<Record<string, Ticket>>): (readonly [string, string])[] =>
  [...ticketIndex(tickets).byKey].map(([key, t]) => [key, t.id] as const).sort(([a], [b]) => (a < b ? -1 : 1)),
);

/** The sessions a link can name, by the names their hub has for them. */
export const namedSessions = steady((sessions: Readonly<Record<string, Session>>): NamedSession[] =>
  Object.entries(sessions)
    .filter(([key]) => parseSessionLink(sessionLink(key)) === key)
    .map(([key, s]) => ({ key, id: s.id, names: [s.name, s.displayName ?? ""].map(oneLine).filter(Boolean) })),
);

const LEADING_KEY = new RegExp(`^${KEY}(?![A-Za-z0-9])`, "i");

const gathered = (pairs: readonly (readonly [string, string])[]): Map<string, string[]> =>
  pairs.reduce((all, [name, key]) => {
    const keys = all.get(name) ?? [];
    return keys.includes(key) ? all : all.set(name, [...keys, key]);
  }, new Map<string, string[]>());

const source = (name: string): string => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");

/** What can be mentioned, of `tickets` and `sessions` (`given`: the names
 *  the person gave sessions, where Desk's settings keep them). A name that
 *  holds a ticket's key mentions the ticket; one two sessions have, neither. */
export const mentionsOf = (
  tickets: readonly (readonly [string, string])[],
  sessions: readonly NamedSession[],
  given: Readonly<Record<string, string>> = {},
): Known => {
  const ids = new Map(tickets);
  const named = sessions.flatMap((s) => [...s.names, oneLine(given[s.key] ?? "")].filter(Boolean).map((name) => [name, s.key] as const));
  const only = [...gathered(named)].flatMap(([name, keys]) =>
    keys.length === 1 && !(name.match(KEYS) ?? []).some((key) => ids.has(key)) ? [[name, keys[0]!] as const] : [],
  );
  const after = named.flatMap(([name, session]) => {
    const key = LEADING_KEY.exec(name)?.[0].toUpperCase();
    return key && ids.has(key) ? [[key, session] as const] : [];
  });
  const longest = only.map(([name]) => name).sort((a, b) => b.length - a.length);
  return {
    tickets: ids,
    sessions: new Map(only),
    namedAfter: gathered(after),
    held: Object.fromEntries(sessions.map((s) => [s.key, { id: s.id }])),
    pattern: new RegExp(`${BEFORE}(?:${[...longest.map(source), KEY].join("|")})${AFTER}`, "g"),
  };
};

/** A name no one writes by chance: a slug of three parts or more with a
 *  number in it ("acme-12-fix-login"), or a key's own shape. */
const SLUG = /^(?=.*\d)(?=.*[A-Za-z])[^\s/_-]+(?:[/_-][^\s/_-]+){2,}$/;
const KEY_SHAPED = /^[A-Z][A-Z0-9]{1,9}-\d{2,7}$/;
/** How many words in a row are no coincidence, whatever they are. */
const TELLING_WORDS = 4;

/** What a session's name needs around it to be taken for a mention, as an
 *  everyday word or phrase can be a name too: nothing, a mark (bold,
 *  quotes, or "session" beside it), or both. */
const markOf = (name: string): "none" | "one" | "both" => {
  const words = name.split(" ");
  if (SLUG.test(name) || KEY_SHAPED.test(name) || words.length >= TELLING_WORDS) return "none";
  if (words.length > 1) return words.every((w) => /^\p{Lu}/u.test(w)) ? "none" : "one";
  return /[/_-]/.test(name) ? "one" : "both";
};

const LETTER = /[\p{L}\p{N}\p{M}]/u;

/** How far around a name its marks are looked for. */
const NEAR = 40;

/** Whether `name`, between `before` and `after`, is a session mentioned:
 *  whole, and marked as it needs to be. */
const isMentioned = (name: string, before: string, after: string): boolean => {
  if (LETTER.test(before.slice(-1)) || LETTER.test(after.charAt(0)) || after.startsWith("/")) return false;
  const need = markOf(name);
  if (need === "none") return true;
  const open = /(?:\*{1,3}|["“])$/.exec(before)?.[0] ?? "";
  const set = open !== "" && after.startsWith(open === "“" ? "”" : open);
  const [left, right] = set ? [before.slice(0, -open.length), after.slice(open.length)] : [before, after];
  const said = /\bsession:?\s+(?:(?:called|named)\s+)?$/i.test(left) || /^\s+session\b/i.test(right);
  return need === "one" ? set || said : set && said;
};

/** `text` in parts: its words, and each ticket and session it mentions. */
export const mentionParts = (text: string, m: Known): MentionPart[] => {
  const parts: MentionPart[] = [];
  let at = 0;
  for (const found of text.matchAll(m.pattern)) {
    const said = found[0];
    const end = found.index + said.length;
    const id = m.tickets.get(said);
    const name = oneLine(said);
    const key = id ? undefined : m.sessions.get(name);
    const session = key && isMentioned(name, text.slice(Math.max(0, found.index - NEAR), found.index), text.slice(end, end + NEAR)) ? key : undefined;
    if (!id && !session) continue;
    if (found.index > at) parts.push({ kind: "text", text: text.slice(at, found.index) });
    parts.push(id ? { kind: "ticket", text: said, id } : { kind: "session", text: said, key: session! });
    at = end;
  }
  if (at < text.length) parts.push({ kind: "text", text: text.slice(at) });
  return parts;
};

/** A name as markdown reads it back: the words themselves, whatever marks
 *  are in them. */
const plain = (name: string): string => name.replace(/[\\`*_[\]<>!~&]/g, "\\$&");

const written = (p: MentionPart): string => {
  switch (p.kind) {
    case "text":
      return p.text;
    case "ticket":
      return `[${p.text}](${ticketLink(p.id)})`;
    case "session":
      return `[${plain(p.text)}](${sessionLink(p.key)})`;
  }
};

/** How many of the last characters of `text` may be the start of a
 *  session's name of several words. */
const growing = (text: string, m: Known): number => {
  const names = [...m.sessions.keys()];
  const near = text.slice(-Math.max(1, ...names.map((name) => name.length))).replace(/\s/g, " ");
  const begun = [...near.matchAll(/(?<![A-Za-z0-9])[^ ]/g)]
    .map(({ index }) => near.slice(index))
    .find((start) => start.includes(" ") && names.some((name) => name.startsWith(start)));
  return begun?.length ?? 0;
};

/** Markdown with each ticket and session it mentions made a link to it;
 *  `arriving` while it is still being said. */
export const linkMentions = (md: string, m: Known, arriving = false): string =>
  linkProse(md, (prose) => mentionParts(prose, m).map(written).join(""), arriving ? (text) => growing(text, m) : undefined);

/** The sessions of ticket `t` Desk has: who it is given to, those linked
 *  to it, and those named after it. */
export const sessionsOn = (t: Pick<Ticket, "key" | "assignee" | "links">, m: Known): string[] => {
  const ids = [...(t.assignee?.kind === "session" ? [t.assignee.id] : []), ...t.links.flatMap((l) => (l.kind === "session" ? [l.session] : []))];
  const own = ids.flatMap((id) => heldKey(m.held, id) ?? []);
  return [...new Set([...own, ...((t.key && m.namedAfter.get(t.key.toUpperCase())) || [])])];
};
