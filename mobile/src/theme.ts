import { useEffect } from "react";
import { applyTheme, useTheme, useThemeStore, type ThemeChoice } from "../../src/theme/store";

const KEPT = "theme";

export const restoreTheme = (): void => {
  const kept = localStorage.getItem(KEPT);
  if (kept) useThemeStore.getState().setChoice(kept);
};

export const chooseTheme = (choice: ThemeChoice): void => {
  useThemeStore.getState().setChoice(choice);
  localStorage.setItem(KEPT, choice);
};

/** Paints the theme in force, and follows the iPhone's light and dark. */
export const usePaintedTheme = (): void => {
  const theme = useTheme();
  useEffect(() => applyTheme(theme), [theme]);
  useEffect(() => {
    const dark = matchMedia("(prefers-color-scheme: dark)");
    const follow = () => useThemeStore.getState().setSystemDark(dark.matches);
    follow();
    dark.addEventListener("change", follow);
    return () => dark.removeEventListener("change", follow);
  }, []);
};
