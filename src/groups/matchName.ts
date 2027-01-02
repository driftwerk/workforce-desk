// Whether a name answers what's typed: one rule for every place that finds a
// thing by its name (⌘K, and a filter over the sidebar), so what one finds the
// other does too. Case, accents and punctuation don't count, and each word
// typed matches the start of a word, as the hub's search of tickets reads them.

/** `exact`: the name itself. `words`: every word typed is in it. */
export type NameMatch = "exact" | "words";

/** The words of `text`, as they are compared. */
export const wordsOf = (text: string): string[] =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Whether each word of `q` starts a word of `text`; never for no words. */
export const hasWords = (q: string, text: string): boolean => {
  const asked = wordsOf(q);
  const held = wordsOf(text);
  return asked.length > 0 && asked.every((w) => held.some((h) => h.startsWith(w)));
};

/** How `name` answers `q`; null when it doesn't. */
export const matchName = (q: string, name: string): NameMatch | null =>
  !hasWords(q, name) ? null : wordsOf(q).join(" ") === wordsOf(name).join(" ") ? "exact" : "words";
