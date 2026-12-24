import { hubCall } from "../hub/client";
import type { HubRef } from "../hub/net";
import { useSettings } from "../settings/store";
import { DAY, NIGHT } from "./builtin";
import { resolveTheme, useThemeStore, type ThemeChoice } from "./store";
import type { ThemeSpec } from "./tokens";

// The person's phones are drawn in Desk's colours: Desk hands its theme to
// the hub on its own computer, which keeps it for them, when the hub's link
// opens and at each change after. Only the main window has links, so only it
// does.

/** A theme's own colours, which a phone derives the rest from as Desk does. */
export type Look = Pick<ThemeSpec, "background" | "signal" | "text" | "overrides">;

export interface Appearance {
  /** The theme in force; none while Desk follows the system, between
   *  `night` and `day`. */
  chosen: Look | null;
  night: Look;
  day: Look;
}

const lookOf = ({ background, signal, text, overrides }: ThemeSpec): Look => ({ background, signal, text, overrides });

export const appearanceOf = (choice: ThemeChoice, custom: readonly ThemeSpec[]): Appearance => ({
  chosen: choice === "system" ? null : lookOf(resolveTheme(choice, custom, true).spec),
  night: lookOf(NIGHT),
  day: lookOf(DAY),
});

/** How long a theme stays as it is before it is handed over: a colour being
 *  dragged is many themes. */
export const SETTLED_MS = 500;

let to: HubRef | null = null;
/** What `to` was last given on this connection, whatever came of it. */
let given: string | null = null;
let settling: ReturnType<typeof setTimeout> | undefined;
let handing = false;
let unwatch = () => {};

/** What `to` hasn't been given yet, once it has settled. Before the settings
 *  are read, nobody knows what the person chose. */
const due = (): string | null => {
  if (!to || settling !== undefined || !useSettings.getState().loaded) return null;
  const { choice, custom } = useThemeStore.getState();
  const now = JSON.stringify(appearanceOf(choice, custom));
  return now === given ? null : now;
};

/** One at a time, across connections too: two at once could land in either
 *  order. */
const handOver = async () => {
  if (handing) return;
  handing = true;
  for (let next = due(); to && next; next = due()) {
    given = next;
    await hubCall(to, "PUT", "/api/desk/appearance", JSON.parse(next)).catch((e: unknown) => console.warn("the theme wasn't handed over for the phones:", e));
  }
  handing = false;
};

const changed = () => {
  clearTimeout(settling);
  settling = setTimeout(() => {
    settling = undefined;
    void handOver();
  }, SETTLED_MS);
};

/** `hub`'s link opened, and it keeps a theme: it is handed Desk's, now and at
 *  each change until `themeUnwanted`. */
export const themeWanted = (hub: HubRef): void => {
  themeUnwanted();
  to = hub;
  const stops = [useThemeStore.subscribe(changed), useSettings.subscribe((s, was) => s.loaded !== was.loaded && changed())];
  unwatch = () => stops.forEach((stop) => stop());
  void handOver();
};

export const themeUnwanted = (): void => {
  unwatch();
  clearTimeout(settling);
  settling = undefined;
  to = null;
  given = null;
};
