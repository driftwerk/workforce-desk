import notice from "../../NOTICE?raw";

/** A stretch of a notice: words, or an address in them. */
export type Piece = { text: string; isLink: boolean };

export interface Notice {
  kind: "heading" | "item" | "text";
  pieces: Piece[];
}

const ADDRESS = /(https?:\/\/[^\s)]*[^\s).,;:])/;

const kindOf = (block: string): Notice["kind"] => {
  if (block.startsWith("- ")) return "item";
  return !block.includes("\n") && !/[.:]$/.test(block) ? "heading" : "text";
};

/** The notices as NOTICE has them, its lines joined for a narrow screen. */
export const noticesIn = (text: string): Notice[] =>
  text
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => ({
      kind: kindOf(block),
      pieces: block
        .replace(/^- /, "")
        .replace(/\s*\n\s*/g, " ")
        .split(ADDRESS)
        .filter(Boolean)
        .map((text) => ({ text, isLink: ADDRESS.test(text) })),
    }));

export const NOTICES = noticesIn(notice);
