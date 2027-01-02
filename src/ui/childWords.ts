import type { ReactNode } from "react";

/** The words `children` are, when they're only text. */
export const childWords = (children: ReactNode): string | null =>
  typeof children === "string" ? children : Array.isArray(children) && children.every((c) => typeof c === "string") ? children.join("") : null;
