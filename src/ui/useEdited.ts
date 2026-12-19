import { useState, type Dispatch, type SetStateAction } from "react";

type Plain = string | number | boolean | null | undefined;

/** What a field edits, starting at `value` and showing it again whenever
 *  `key` (`value` itself, by default) changes: in the same render, so an
 *  edit made before it shows is never put back after. */
export function useEdited<T extends Plain>(value: T): [T, Dispatch<SetStateAction<T>>];
export function useEdited<T>(value: T, key: Plain): [T, Dispatch<SetStateAction<T>>];
export function useEdited<T>(value: T, key: unknown = value): [T, Dispatch<SetStateAction<T>>] {
  const [edited, setEdited] = useState(value);
  const [at, setAt] = useState(key);
  if (!Object.is(at, key)) {
    setAt(key);
    setEdited(value);
  }
  return [edited, setEdited];
}
