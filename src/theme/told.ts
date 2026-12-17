import { useEffect, useRef, useState } from "react";
import { deskReady, windowBackground } from "../platform";
import { applyTheme } from "./store";
import type { Theme, Token } from "./tokens";

/** A window of Desk's own that wears the theme the main window tells it:
 *  the theme as last told, kept the same while it doesn't change, and
 *  worn, the window shown on the first, its own background the theme's
 *  `ground`. */
export function useToldTheme(ground: Token = "raised"): (theme: Theme) => void {
  const [theme, setTheme] = useState<Theme | null>(null);
  const shown = useRef(false);
  useEffect(() => {
    if (!theme) return;
    applyTheme(theme);
    const colour = theme.colors[ground];
    void (shown.current ? windowBackground(colour) : deskReady(colour)).catch(() => undefined);
    shown.current = true;
  }, [theme]);
  return (next) => setTheme((was) => (was && JSON.stringify(was) === JSON.stringify(next) ? was : next));
}
