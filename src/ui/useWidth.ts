import { useLayoutEffect, useState } from "react";

/** How wide `el` is, as it resizes; null while it can't be measured (no
 *  element, or no ResizeObserver). */
export const useWidth = (el: HTMLElement | null): number | null => {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setWidth(el.getBoundingClientRect().width);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return width;
};
