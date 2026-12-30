import { graphemes } from "../ui/graphemes";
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
/** The mark a line ends on where it was cut. */
export const CUT = "…";
/** What a cut line sheds before its mark: spaces and loose punctuation. */
const LOOSE_END = /[\s,:;.\-–—(]+$/;

/** `s` at most `max` characters long, cut where a character ends, and
 *  marked where it was. */
export const clip = (s: string, max: number): string => {
  if (s.length <= max) return s;
  const kept = graphemes(s);
  return kept.length > max ? `${kept.slice(0, max - 1).join("").trimEnd()}${CUT}` : s;
};

/** `line` without the mark it was cut at. */
export const bare = (line: string): string => (line.endsWith(CUT) ? line.slice(0, -CUT.length) : line);

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?";
const DATE = `(?:(?:on\\s+)?(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\\b,?\\s+)?(?:\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:\\s+\\d{4})?|${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?:,?\\s+\\d{4})?|\\d{4}-\\d{2}-\\d{2}|(?:today|yesterday)(?![\\w'’])))`;
const TIME = "(?:(?:at|about|around|~)\\s*)?\\d{1,2}(?::\\d{2}(?:\\s*[ap]\\.?m\\.?)?|\\.\\d{2}\\s*[ap]\\.?m\\.?)(?:\\s*(?:utc|gmt|bst|cet)\\b)?";
const SEP = "[\\s,:;.\\-–—]*";
/** A mark that ends an opening, then a space. */
const ENDS = "\\s*[,!.:;—–-]+(?:\\s+|$)";
const STAMP = `(?:${DATE}${SEP})?(?:${TIME}${SEP})?(?:about\\s+)?`;

/** Openings that say nothing of what a thread is about, stripped in turn
 *  until none is left. A word that may begin what it is about (an update,
 *  a status, a note, a date or a time) is one only where a mark follows it,
 *  or a date or time after the word. */
const OPENINGS: readonly RegExp[] = [
  new RegExp(`^(?:working\\s+notes?|fyi)\\b${SEP}${STAMP}`, "i"),
  new RegExp(`^(?:status\\s+update|update|status|notes?)(?:${ENDS}|\\s+(?=${DATE}|${TIME}|about\\b))${STAMP}`, "i"),
  new RegExp(`^${DATE}(?:\\s+${TIME})?${ENDS}`, "i"),
  new RegExp(`^${TIME}${ENDS}`, "i"),
  /^#[a-z][\w-]*(?:[\s,:;.!-]+|$)/i,
  /^(?:hi|hey|hello|yo|morning|evening|good\s+(?:morning|afternoon|evening))\b(?:\s+[\w-]+)?\s*[,!.:;—–-]+(?:\s+|$)/i,
  /^(?:hi|hey|hello|yo)\s+(?=\S+\s+\S)/i,
  /^(?:ok(?:ay)?|right|so|um+|well|alright|thanks|thank\s+you)\b\s*[,!.:;—–-]+(?:\s+|$)/i,
  /^(?:ok(?:ay)?|alright)\s+(?:so\s+)?/i,
  /^(?:so|um+)\s+(?!(?:many|much|far|long|few)\b)/i,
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
  if (!kept.length) return clip(sentence, SHORT_MAX);
  const cut = kept.length < words.length;
  while (cut && kept.length > 2 && TRAILING.has(kept.at(-1)!.toLowerCase().replace(/[^\p{L}]/gu, ""))) kept.pop();
  const line = kept.join(" ").replace(LOOSE_END, "");
  return cut ? `${line}${CUT}` : line;
};

const summarise = (text: string): Summary | null => {
  const [line] = linesOf(text);
  if (!line) return null;
  return { short: capital(gist(sentenceOf(line))), full: capital(clip(line, FULL_MAX)) };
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

/** `line` at most `SHORT_MAX` characters long, cut at the end of a word
 *  where that keeps half of it at least, else where a character ends; marked
 *  where it was. */
const clipWords = (line: string): string => {
  const chars = graphemes(line);
  if (chars.length <= SHORT_MAX) return line;
  const head = chars.slice(0, SHORT_MAX - 1).join("");
  const words = (/\s/.test(chars[SHORT_MAX - 1]!) ? head : head.replace(/\s+\S*$/, "")).replace(LOOSE_END, "");
  return graphemes(words).length >= SHORT_MAX / 2 ? `${words}${CUT}` : clip(line, SHORT_MAX);
};

/** A name a thread was given, as its summary: kept whole, its short line
 *  cut at a word where it is too long. */
export const namedSummary = (name: string): Summary => {
  const full = name.replace(/\s+/g, " ").trim();
  return { short: clipWords(full), full };
};

/** The summary of the first of `texts` that holds words. */
export const firstSummary = (texts: readonly (string | null | undefined)[]): Summary | null =>
  texts.reduce<Summary | null>((found, t) => found ?? summaryOf(t), null);
