// Text cut where a reader sees characters end, so an emoji made of several
// code points (👩🏽‍💻, 🇬🇧, ❤️) is kept whole or left out, never split.

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The mark a text ends on where it was cut. */
export const CUT = "…";

export const graphemes = (text: string): string[] => Array.from(segmenter.segment(text), (s) => s.segment);

/** The first `n` characters of `text`, reading no further. */
export const takeGraphemes = (text: string, n: number): string[] => {
  const kept: string[] = [];
  if (n <= 0) return kept;
  for (const { segment } of segmenter.segment(text)) if (kept.push(segment) >= n) break;
  return kept;
};

/** Whether `text` holds more than `n` characters. */
export const longerThan = (text: string, n: number): boolean => text.length > n && takeGraphemes(text, n + 1).length > n;

/** The first character `text` shows, if any. */
export const firstGrapheme = (text: string): string | undefined => segmenter.segment(text)[Symbol.iterator]().next().value?.segment;

/** At most `n` characters of `text`, then `more` when it's cut; with `fit`,
 *  `more` is among the `n` and what's kept is trimmed before it, its
 *  leading spaces dropped rather than left as `more` alone. */
export const clip = (text: string, n: number, { more = CUT, fit = false }: { more?: string; fit?: boolean } = {}): string => {
  if (text.length <= n) return text;
  const first = takeGraphemes(text, n + 1);
  if (first.length <= n) return text;
  if (!fit) return first.slice(0, n).join("") + more;
  const mark = graphemes(more).length;
  const room = Math.max(0, n - mark);
  const kept = first.slice(0, room).join("").trimEnd();
  if (kept) return `${kept}${more}`;
  return room ? clip(text.trimStart(), n, { more, fit }) : n >= mark ? more : "";
};
