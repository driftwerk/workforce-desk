import { plain } from "./plain";

/** A text's first line with anything in it, as plain words. */
export const firstLine = (text: string | null | undefined): string =>
  plain(text ?? "")
    .split("\n")
    .find((l) => l.trim())
    ?.trim()
    .slice(0, 200) ?? "";

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
