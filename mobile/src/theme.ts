import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { applyTheme, resolveTheme, useThemeStore, type Mode } from "../../src/theme/store";
import type { Theme } from "../../src/theme/tokens";
import { themeOf, type Appearance } from "./appearance";
import { paired, useComputers } from "./computers";
import { useLive } from "./live";
import { setStyle } from "./native";

/** As Desk looks on the person's computer, or one of Desk's own modes. */
export type Choice = "desk" | Mode;

const KEPT = "theme";

const darkness = (): MediaQueryList => matchMedia("(prefers-color-scheme: dark)");

export const restoreTheme = (): void => {
  const { setChoice, setSystemDark } = useThemeStore.getState();
  setChoice(localStorage.getItem(KEPT) ?? "desk");
  setSystemDark(darkness().matches);
};

export const chooseTheme = (choice: Choice): void => {
  useThemeStore.getState().setChoice(choice);
  localStorage.setItem(KEPT, choice);
};

/** How Desk looks on the first paired of the person's computers that says. */
const useAppearance = (): Appearance | null => {
  const computers = paired(useComputers((s) => s.list));
  return useLive((s) => computers.map((c) => s.desks[c.id]?.appearance).find((a) => !!a) ?? null);
};

/** The looks to choose from, and the one in force: as Desk only once a
 *  computer says how that is. */
export const useLooks = (): { offered: Choice[]; choice: Choice } => {
  const appearance = useAppearance();
  const kept = useThemeStore((s) => s.choice) as Choice;
  return {
    offered: [...(appearance ? (["desk"] as const) : []), "system", "night", "day"],
    choice: kept === "desk" && !appearance ? "system" : kept,
  };
};

/** The theme in force, and whether the iPhone's light and dark choose it. */
const useLook = (): { theme: Theme; follows: boolean } => {
  const appearance = useAppearance();
  const { choice } = useLooks();
  const dark = useThemeStore((s) => s.systemDark);
  const theme = useMemo(() => (choice === "desk" && appearance ? themeOf(appearance, dark) : resolveTheme(choice, [], dark)), [choice, appearance, dark]);
  return { theme, follows: choice === "system" || (choice === "desk" && !appearance?.chosen) };
};

/** Whether the theme in force is known: how a computer's Desk looked comes
 *  only with the rest of what was kept of it, and not at all while the
 *  iPhone keeps that locked. */
const useLookKnown = (): boolean => {
  const { list, locked } = useComputers();
  const { choice } = useLooks();
  const restored = useLive((s) => !!list && paired(list).every((c) => s.restored[c.id]));
  const known = useRef(false);
  known.current ||= !!list && (choice !== "system" || restored);
  return known.current || locked;
};

/** Paints the theme in force once it's known, which the return value says,
 *  and follows the iPhone's light and dark. */
export const usePaintedTheme = (): boolean => {
  const { theme, follows } = useLook();
  const style = follows ? "system" : theme.dark ? "dark" : "light";
  const known = useLookKnown();
  useLayoutEffect(() => {
    if (known) applyTheme(theme);
  }, [theme, known]);
  useEffect(() => {
    if (known) setStyle(style).catch((e: unknown) => console.warn("the iPhone’s own parts weren’t restyled:", e));
  }, [style, known]);
  useEffect(() => {
    const dark = darkness();
    const follow = () => useThemeStore.getState().setSystemDark(dark.matches);
    dark.addEventListener("change", follow);
    return () => dark.removeEventListener("change", follow);
  }, []);
  return known;
};
