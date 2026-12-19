import { useCallback, useLayoutEffect, useRef } from "react";

/** `f` as one function for as long as the component is there, calling the
 *  `f` of its latest render: a handler a memoised child takes without being
 *  drawn again each time its parent is. */
export function useStable<A extends unknown[], R>(f: (...args: A) => R): (...args: A) => R {
  const latest = useRef(f);
  useLayoutEffect(() => {
    latest.current = f;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}
