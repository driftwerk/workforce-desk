import { ticketLink } from "../shell/links";

// Ticket keys in markdown ("PLT-2554") become links to the ticket they
// name, so each is drawn as a chip with its state; an agent's words are
// linked the same way (see mentions/find.ts). Code, links already there,
// addresses, directives and HTML are left as written.

/** A key: a project's letters, a dash, a number. */
export const KEY = String.raw`[A-Z][A-Z0-9]{1,9}-\d{1,7}`;

/** What can't come right before or after a mention: it is then part of a
 *  word, an address, a file's name or a longer key. Underscores around it
 *  (emphasis) are fine. */
export const BEFORE = String.raw`(?<![A-Za-z0-9/#.@-])`;
export const AFTER = String.raw`(?![A-Za-z0-9-]|\.[a-z0-9])`;

const KEYS = new RegExp(BEFORE + KEY + AFTER, "g");

/** What in prose is never rewritten: code spans, links and images (their
 *  words may hold brackets of their own), directives, HTML tags, autolinks
 *  and bare addresses. */
const KEEP =
  /(`+)[\s\S]*?\1|!?\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]\((?:[^()\n]|\([^()\n]*\))*\)|!?\[[^[\]\n]*\]\[[^[\]\n]*\]|:{1,3}[a-z][\w-]*(?:\[[^[\]\n]*\](?:\{[^{}\n]*\})?|\{[^{}\n]*\})|<\/?[a-z][^<>\n]*>|<[^<>\s]+>|\b(?:https?|desk):\/\/[^\s<>"']+/gi;

/** As {@link KEEP}, and a name in brackets, in text that defines any. */
const KEEP_REFERENCES = new RegExp(String.raw`${KEEP.source}|!?\[[^[\]\n]*\]`, "gi");

/** A reference link's definition: `[name]: address "title"`. */
const DEFINITION = /^ {0,3}\[[^[\]\n]+\]:/m;

/** A fence's opening line, in a quote or a list's item too: three or more
 *  backticks or tildes. */
const FENCE = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])[ \t]))*[ \t]*(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_END = /^[\s>]*(`{3,}|~{3,})\s*$/;

/** Indented code: four spaces or a tab in, and not a list's own line. */
const INDENTED = /^(?: {4}|\t)(?!\s*(?:[-*+]|\d+[.)])\s)/;

/** HTML that opens a block, up to the next empty line. */
const HTML = /^ {0,3}<(?:\/?[a-z][\w-]*(?=[\s/>]|$)|!--)/i;

/** A line no code span reaches into from the line before it. */
const BLOCK = /^[ \t]*(?:$|>|\||#{1,6}[ \t]|(?:[-*+]|\d{1,9}[.)])[ \t])/;

/** Something opened and not closed yet: code, a tag, a link. */
const OPEN = /`|<[A-Za-z/!]|\[[^\]]*$|\[[^\]]*\]\([^)]*$/;

/** `md` in runs of lines: prose, and what is left as written. */
const runsOf = (md: string): { prose: boolean; text: string }[] => {
  const runs: { prose: boolean; text: string }[] = [];
  let fence: string | null = null;
  let html = false;
  for (const line of md.split("\n")) {
    const inFence = fence;
    if (fence) {
      const end = FENCE_END.exec(line)?.[1];
      if (end && end[0] === fence[0] && end.length >= fence.length) fence = null;
    } else {
      html = line.trim() !== "" && (html || HTML.test(line));
      if (!html) fence = FENCE.exec(line)?.[1] ?? null;
    }
    const prose = !inFence && !fence && !html && !INDENTED.test(line) && !DEFINITION.test(line);
    const last = runs.at(-1);
    if (prose && last?.prose && !BLOCK.test(line)) last.text += `\n${line}`;
    else runs.push({ prose, text: line });
  }
  return runs;
};

/** Where `text` has prose, between what is never rewritten. */
const proseIn = (text: string, keep: RegExp): [from: number, to: number][] => {
  const kept = [...text.matchAll(keep)];
  const starts = [0, ...kept.map((m) => m.index + m[0].length)];
  return starts.map((from, i) => [from, kept[i]?.index ?? text.length]);
};

/** How much of `text`, words still arriving with `spans` of prose, can't
 *  change any more: up to its last whole word, and nothing opened and not
 *  closed. */
const settledIn = (text: string, spans: readonly [number, number][]): number => {
  for (const [from, to] of spans) {
    const open = text.slice(from, to).search(OPEN);
    if (open >= 0) return from + open;
  }
  return text.search(/\S*$/);
};

/** `md` with its prose, and only that, as `link` writes it. While it is
 *  `arriving`, its unfinished end is left as it is: a mention there may be
 *  the start of a longer one, or of code. */
export const linkProse = (md: string, link: (prose: string) => string, arriving = false): string => {
  const keep = DEFINITION.test(md) ? KEEP_REFERENCES : KEEP;
  const runs = runsOf(md);
  return runs
    .map(({ prose, text }, i) => {
      if (!prose) return text;
      const spans = proseIn(text, keep);
      const settled = arriving && i === runs.length - 1 ? settledIn(text, spans) : text.length;
      return spans
        .map(([from, to], n) => {
          const end = Math.max(from, Math.min(to, settled));
          return link(text.slice(from, end)) + text.slice(end, spans[n + 1]?.[0]);
        })
        .join("");
    })
    .join("\n");
};

/** `md` with each key that `idOf` knows made a link to its ticket. */
export const linkTicketKeys = (md: string, idOf: (key: string) => string | undefined): string =>
  linkProse(md, (prose) =>
    prose.replace(KEYS, (key) => {
      const id = idOf(key);
      return id ? `[${key}](${ticketLink(id)})` : key;
    }),
  );
