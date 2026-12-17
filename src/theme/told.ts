import { useEffect, useRef, useState } from "react";
import { deskReady, windowBackground } from "../platform";
import { applyTheme } from "./store";
import type { Theme } from "./tokens";

/** A window of Desk's own that wears the theme the main window tells it:
 *  the theme as last told, kept the same while it doesn't change, and
 *  worn, the window shown on the first. */
export function useToldTheme(): (theme: Theme) => void {
  const [theme, setTheme] = useState<Theme | null>(null);
  const shown = useRef(false);
  useEffect(() => {
    if (!theme) return;
    applyTheme(theme);
    const ground = theme.colors.raised;
    void (shown.current ? windowBackground(ground) : deskReady(ground)).catch(() => undefined);
    shown.current = true;
  }, [theme]);
  return (next) => setTheme((was) => (was && JSON.stringify(was) === JSON.stringify(next) ? was : next));
}
