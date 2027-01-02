// "Find a session" (DW-1391): what is typed in the sidebar's field and which
// of its rows answer it. Nothing here is saved: the groups, their folding and
// the scroll position come back as they were once the field is empty.

import { create } from "zustand";
import { hasWords, matchName, wordsOf } from "./matchName";
import type { ItemKey, Shown } from "./model";

/** What is known of one row, to match what's typed against. */
export interface Findable {
  /** As the sidebar shows it. */
  name: string;
  /** Its ticket: the title, after its key unless the name says it. */
  title: string | null;
  /** The group it sits in, by name; none in Ungrouped. */
  group: string | null;
  /** The machine or hub it is on, when that isn't this computer. */
  place: string | null;
  folder: string | null;
  /** The name it had before it was given the one shown. */
  was: string | null;
}

export interface Section {
  id: string;
  items: ItemKey[];
  /** How many the group has in all. */
  of: number;
}

export interface Found {
  /** The groups with a match, each with its matches only, in the sidebar's
   *  order. */
  sections: Section[];
  /** Some session's name matches: `matches` holds those alone. */
  named: boolean;
  matches: ItemKey[];
  /** Those that mention it elsewhere than in their name, while some names
   *  match: behind a line of their own. */
  more: ItemKey[];
  /** The row to start on: the one of exactly that name, else the first. */
  first: ItemKey | null;
}

const mentions = (q: string, f: Findable): boolean => hasWords(q, [f.name, f.title, f.group, f.place, f.folder, f.was].filter(Boolean).join(" "));

/** The sections holding only `keep`, those left empty gone. */
export const sectionsOf = (shown: readonly Shown[], keep: ReadonlySet<ItemKey>): Section[] =>
  shown.flatMap((g) => {
    const items = g.items.filter((k) => keep.has(k));
    return items.length ? [{ id: g.id, items, of: g.items.length }] : [];
  });

/** What answers `q`: the rows whose name does; when none do, those that
 *  mention it in their ticket, group, machine or folder. */
export const findIn = (q: string, shown: readonly Shown[], about: (key: ItemKey) => Findable | null): Found => {
  const named: ItemKey[] = [];
  const more: ItemKey[] = [];
  let exact: ItemKey | null = null;
  for (const key of shown.flatMap((g) => g.items)) {
    const f = about(key);
    if (!f) continue;
    const how = matchName(q, f.name);
    if (how) named.push(key);
    else if (mentions(q, f)) more.push(key);
    if (how === "exact") exact ??= key;
  }
  const matches = named.length ? named : more;
  return { sections: sectionsOf(shown, new Set(matches)), named: named.length > 0, matches, more: named.length ? more : [], first: exact ?? matches[0] ?? null };
};

/** The second line that says why a row is there when its name doesn't: its
 *  ticket, else (`grouped`: unless its heading says it) its group, its folder
 *  or its first name. Null when the row shows it already. */
export const whyOf = (q: string, f: Findable, grouped: boolean): string | null => {
  if (matchName(q, f.name)) return null;
  const says = (text: string | null): text is string => !!text && hits(q, text).length > 0;
  if (says(f.title)) return f.title;
  if (says(f.group)) return grouped ? null : f.group;
  if (says(f.place)) return null;
  if (says(f.folder)) return f.folder;
  return says(f.was) ? `Was ${f.was}` : null;
};

/** The parts of `text` that answer `q`, as [from, to): the start of each word
 *  a typed word begins, as `hasWords` matches them, run together where only
 *  punctuation parts them ("VEL-88"). */
export const hits = (q: string, text: string): [number, number][] => {
  const asked = wordsOf(q);
  const out: [number, number][] = [];
  let wholeTo = -1;
  for (const m of text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
    const word = wordsOf(m[0]).join("");
    const len = Math.max(0, ...asked.filter((a) => word.startsWith(a)).map((a) => a.length));
    if (!len) continue;
    // Back to the text's own characters: an accent is none once folded.
    let end = 0;
    let folded = 0;
    for (const c of m[0]) {
      const n = wordsOf(c).join("").length;
      if (folded >= len && n) break;
      folded += n;
      end += c.length;
    }
    const from = m.index;
    const last = out.at(-1);
    if (last && last[1] === wholeTo && /^[^\s\p{L}\p{N}]+$/u.test(text.slice(wholeTo, from))) last[1] = from + end;
    else out.push([from, from + end]);
    wholeTo = end === m[0].length ? from + end : -1;
  }
  return out;
};

// ── What's typed ──────────────────────────────────────────────────────────

/** What the sidebar shows for it, as the field and the line above the foot
 *  say it. */
export interface Results {
  /** The rows in sight, in order: what ↑ and ↓ move among. */
  order: readonly ItemKey[];
  selected: ItemKey | null;
  /** The selected row in words, for a screen reader. */
  says: string;
  count: number;
  /** Sessions that need you and aren't among them. */
  hiddenNeeds: number;
  /** Those are what's shown now. */
  needsShown: boolean;
}

interface Find {
  text: string;
  /** The row moved to with ↑ and ↓; none: the first. */
  at: ItemKey | null;
  /** The line of those that only mention it is open. */
  more: boolean;
  /** Shows the hidden sessions that need you, in place of the matches. */
  needs: boolean;
  /** Groups folded in these results. */
  folded: ReadonlySet<string>;
  results: Results;
}

const NOTHING: Results = { order: [], selected: null, says: "", count: 0, hiddenNeeds: 0, needsShown: false };
const FRESH = { at: null, more: false, needs: false, folded: new Set<string>() };

export const useFind = create<Find>(() => ({ text: "", ...FRESH, results: NOTHING }));

/** What is looked for; empty while nothing is. */
export const sought = (s: Pick<Find, "text">): string => s.text.trim();
export const finding = (): boolean => sought(useFind.getState()) !== "";

export const setFind = (text: string): void => useFind.setState((s) => (sought({ text }) === sought(s) ? { text } : { text, ...FRESH }));
export const clearFind = (): void => useFind.setState({ text: "", ...FRESH });

/** ↑ or ↓: the row before or after the one selected, if there is one. */
export const moveFind = (by: -1 | 1): void =>
  useFind.setState(({ results: { order, selected } }) => {
    const to = order[(selected ? order.indexOf(selected) : -1) + by];
    return to ? { at: to } : {};
  });

/** Selects `key`, as opening it from here does. */
export const pickFound = (key: ItemKey): void => useFind.setState({ at: key });

export const toggleMore = (): void => useFind.setState((s) => ({ more: !s.more }));
export const showNeeds = (needs: boolean): void => useFind.setState({ needs, at: null, folded: new Set() });
export const foldFound = (id: string): void =>
  useFind.setState((s) => {
    const folded = new Set(s.folded);
    if (!folded.delete(id)) folded.add(id);
    return { folded };
  });

export const publishFound = (results: Results | null): void =>
  useFind.setState((s) => {
    const now = results ?? NOTHING;
    const was = s.results;
    const same = (Object.keys(now) as (keyof Results)[]).every((k) => (k === "order" ? now.order.join("\n") === was.order.join("\n") : now[k] === was[k]));
    return same ? s : { results: now };
  });

/** Presses a row, as a click on it: whether it opened anything. Set by the
 *  rows, which are the only ones to know. */
export const rowPress: { current: ((key: ItemKey) => boolean) | null } = { current: null };
