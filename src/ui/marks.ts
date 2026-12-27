/** A run of text, and whether it is what was searched for. */
export interface Part {
  text: string;
  match: boolean;
}

const MATCH_START = "\uE000";
const MATCH_END = "\uE001";

/** The hub's snippet as text and matches; never HTML. */
export const snippetParts = (snippet: string): Part[] => {
  const parts: Part[] = [];
  for (const [i, chunk] of snippet.split(MATCH_START).entries()) {
    if (i === 0) {
      if (chunk) parts.push({ text: chunk, match: false });
      continue;
    }
    const [hit = "", ...rest] = chunk.split(MATCH_END);
    if (hit) parts.push({ text: hit, match: true });
    const after = rest.join("");
    if (after) parts.push({ text: after, match: false });
  }
  return parts;
};

/** `text` with each run of `terms` marked as one, so a phrase reads whole. */
export const phraseParts = (text: string, terms: readonly string[]): Part[] => {
  if (!terms.length) return [{ text, match: false }];
  const one = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text
    .split(new RegExp(`((?:${one})(?:\\s+(?:${one}))*)`, "gi"))
    .flatMap((part, i) => (part ? [{ text: part, match: i % 2 === 1 }] : []));
};

/** A match's words: marked where its hub marked them, else where they hold
 *  the words searched for. */
export const excerptParts = (excerpt: string, terms: readonly string[]): Part[] => (excerpt.includes(MATCH_START) ? snippetParts(excerpt) : phraseParts(excerpt, terms));
