import { plain } from "../ui/plain";

// A thread's one-line summary, made from its own words: boilerplate,
// greetings, quotes and markdown left out, the gist in a few words, the
// same words always giving the same line.

/** What a thread is about: a few words for its row, its whole line for a
 *  closer look. */
export interface Summary {
  short: string;
  full: string;
}

/** The most words a short line keeps. */
export const SHORT_WORDS = 8;
/** The longest a short line is, in characters. */
export const SHORT_MAX = 48;
/** The longest a full line is, in characters. */
export const FULL_MAX = 280;

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const DATE = `(?:(?:on\\s+)?(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\\s+)?(?:\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:\\s+\\d{4})?|${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?|\\d{4}-\\d{2}-\\d{2}|today|yesterday))`;
const TIME = "(?:(?:at|about|around|~)\\s*)?\\d{1,2}[:.]\\d{2}(?:\\s*[ap]\\.?m\\.?)?(?:\\s*(?:utc|gmt|bst|cet))?";
const SEP = "[\\s,:;.\\-–—]*";

/** Openings that say nothing of what a thread is about, stripped in turn
 *  until none is left. */
const OPENINGS: readonly RegExp[] = [
  new RegExp(`^(?:working\\s+notes?|notes?|update|status|fyi)\\b${SEP}(?:${DATE}${SEP})?(?:${TIME}${SEP})?(?:about\\s+)?`, "i"),
  new RegExp(`^${DATE}${SEP}(?:${TIME}${SEP})?`, "i"),
  new RegExp(`^${TIME}${SEP}`, "i"),
  /^#[\w-]+[\s,:;.!-]*/,
  /^(?:hi|hey|hello|yo|morning|evening|good\s+(?:morning|afternoon|evening))\b(?:\s+[\w-]+)?[\s]*[,!.:;—–-]\s*/i,
  /^(?:hi|hey|hello|yo)\s+/i,
  /^(?:ok(?:ay)?|right|so|um+|well|alright|thanks|thank\s+you)\b\s*[,!.:;—–-]\s*/i,
  /^(?:ok(?:ay)?|alright)\s+(?:so\s+)?/i,
  /^(?:so|well|um+)\s+/i,
  /^(?:please|pls|can\s+(?:you|u)|could\s+you|would\s+you|will\s+you)\s+/i,
];

/** Words a short line doesn't end on. */
const TRAILING = new Set(["a", "an", "the", "and", "or", "but", "to", "of", "in", "on", "at", "for", "with", "by", "from", "about", "is", "are", "was", "be", "that", "so", "as", "if", "it", "its", "my", "your", "our", "this"]);

const stripOpenings = (line: string): string => {
  const next = OPENINGS.reduce((s, re) => s.replace(re, ""), line).trim();
  return next === line ? line : stripOpenings(next);
};

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const unquoted = (s: string): string => s.replace(/["“”«»]/g, "").trim();

/** The lines of `text` worth reading: quoted lines and code left out, as
 *  plain words, with nothing but an opening on them dropped. */
const linesOf = (text: string): string[] =>
  plain(
    text
      .split("\n")
      .filter((l) => !/^\s{0,3}>/.test(l))
      .join("\n"),
  )
    .split("\n")
    .map((l) => unquoted(stripOpenings(l.replace(/\s+/g, " ").trim())))
    .filter((l) => /[\p{L}\p{N}]/u.test(l));

/** The first sentence of `line`, where it holds a few words. */
const sentenceOf = (line: string): string => {
  const end = /[.!?](?=\s+\S)/.exec(line);
  const first = end ? line.slice(0, end.index + (end[0] === "?" ? 1 : 0)) : line;
  return (first.split(" ").length >= 2 ? first : line).replace(/[.!:;,]+$/, "");
};

/** At most `SHORT_WORDS` words of `sentence`, not past `SHORT_MAX`, ending
 *  on a word that carries meaning; marked where it was cut. */
const gist = (sentence: string): string => {
  const words = sentence.split(" ");
  const kept: string[] = [];
  for (const w of words) {
    if (kept.length >= SHORT_WORDS || [...kept, w].join(" ").length > SHORT_MAX) break;
    kept.push(w);
  }
  if (!kept.length) return `${sentence.slice(0, SHORT_MAX - 1).trimEnd()}…`;
  const cut = kept.length < words.length;
  while (cut && kept.length > 2 && TRAILING.has(kept.at(-1)!.toLowerCase().replace(/[^\p{L}]/gu, ""))) kept.pop();
  const line = kept.join(" ").replace(/[\s,:;.\-–—(]+$/, "");
  return cut ? `${line}…` : line;
};

const clipFull = (s: string): string => (s.length > FULL_MAX ? `${s.slice(0, FULL_MAX - 1).trimEnd()}…` : s);

const summarise = (text: string): Summary | null => {
  const [line] = linesOf(text);
  if (!line) return null;
  return { short: capital(gist(sentenceOf(line))), full: capital(clipFull(line)) };
};

const CACHE_MAX = 4000;
const cache = new Map<string, Summary | null>();

/** What `text` is about, in a short line and a full one; null when it holds
 *  no words. Made once for the same words. */
export const summaryOf = (text: string | null | undefined): Summary | null => {
  if (!text?.trim()) return null;
  if (cache.has(text)) return cache.get(text)!;
  const made = summarise(text);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(text, made);
  return made;
};

/** A name a thread was given, as its summary: kept whole, its short line
 *  cut where it is too long. */
export const namedSummary = (name: string): Summary => {
  const full = name.replace(/\s+/g, " ").trim();
  return { short: full.length > SHORT_MAX ? `${full.slice(0, SHORT_MAX - 1).trimEnd()}…` : full, full };
};

/** The summary of the first of `texts` that holds words. */
export const firstSummary = (texts: readonly (string | null | undefined)[]): Summary | null =>
  texts.reduce<Summary | null>((found, t) => found ?? summaryOf(t), null);
