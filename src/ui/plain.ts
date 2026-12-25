/** Markdown as one-glance plain text, for tiles and previews. */
export const plain = (md: string): string =>
  md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|\*|_|~~)(\S[\s\S]*?\S|\S)\1/g, "$2")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();

/** The hub's words with its code marks dropped and nothing else touched:
 *  for a line that names tools and paths, where `plain`'s emphasis rule
 *  would eat a `_`. */
export const unticked = (text: string): string => text.replaceAll("`", "");

/** A notice's first line of text, short. */
export const firstLine = (text: string): string => text.split("\n").find((l) => l.trim())?.trim().slice(0, 200) ?? "";
