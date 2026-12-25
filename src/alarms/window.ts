import { emitTo } from "@tauri-apps/api/event";
import { invoke, listen } from "../platform";
import type { Theme } from "../theme/tokens";
import type { AlarmPosition, AlarmSize, Ringing } from "./alarm";

/** What each alarm window's label starts with: their capability names it. */
export const ALARM_PREFIX = "alarm-";

export const isAlarmWindow = (label: string): boolean => label.startsWith(ALARM_PREFIX);

/** What the main window tells one alarm window: the alarms it shows,
 *  ringing or missed, newest first, in which theme. */
export interface AlarmState {
  alarms: Ringing[];
  theme: Theme;
}

/** What a popup asks of one alarm: snooze or dismiss it, open its agent
 *  in Desk (or one `part` of what pops up together), or snooze for an hour
 *  the item of your Needs you list it pops up. */
export interface AlarmAction {
  id: string;
  act: "snooze" | "dismiss" | "open" | "snooze_item";
  part?: string;
}

export const sendAlarmState = (label: string, state: AlarmState): Promise<void> => emitTo(label, "alarm-state", state);
export const onAlarmState = (f: (state: AlarmState) => void) => listen<AlarmState>("alarm-state", (e) => f(e.payload));

/** The window `label` is listening, and wants to be told. */
export const alarmReady = (label: string): Promise<void> => emitTo("main", "alarm-ready", label);
export const onAlarmReady = (f: (label: string) => void) => listen<string>("alarm-ready", (e) => f(e.payload));

/** How tall one window's stack of `alarms` is (`fits`), as the window
 *  measures it. */
export interface AlarmFit {
  label: string;
  fits: string;
  height: number;
}

/** What one window shows, as its measured height holds for. */
export const fitsOf = (alarms: readonly Ringing[]): string => alarms.map((r) => `${r.id}:${r.size}:${r.at}`).join("|");

export const tellFit = (fit: AlarmFit): Promise<void> => emitTo("main", "alarm-fit", fit);
export const onAlarmFit = (f: (fit: AlarmFit) => void) => listen<AlarmFit>("alarm-fit", (e) => f(e.payload));

/** One card on an alarm window's page, in CSS pixels from its top left. */
export interface Card {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}

const cardOf = (el: Element, radius: number): Card => {
  const { x, y, width, height } = el.getBoundingClientRect();
  return { x, y, width, height, radius };
};

/** Where the cards on `page` stand; the whole page while it overflows, as
 *  its scroll bar stands beside them. */
export const cardsOf = (page: HTMLElement): Card[] =>
  page.scrollHeight > page.clientHeight
    ? [cardOf(page, 0)]
    : [...page.querySelectorAll(".pop")].map((card) => cardOf(card, parseFloat(getComputedStyle(card).borderTopLeftRadius) || 0));

/** Tells Desk where this window's cards stand: a clear window takes clicks
 *  on them alone. */
export const tellCards = (cards: Card[]): Promise<void> => invoke("alarm_cards", { cards });

export const askAlarm = (action: AlarmAction): Promise<void> => emitTo("main", "alarm-action", action);
export const onAlarmAction = (f: (action: AlarmAction) => void) => listen<AlarmAction>("alarm-action", (e) => f(e.payload));

/** The screens an alarm may show on, by id, and which of them Desk and the
 *  pointer are on (as `alarm_screens` answers). */
export interface Screens {
  screens: string[];
  desk: string | null;
  active: string | null;
}

/** One alarm window, as `alarm_windows_show` shows it. */
export interface Shown {
  label: string;
  position: AlarmPosition;
  screen: string;
  width: number;
  height: number;
  overFullScreen: boolean;
}

const WIDTH: Record<AlarmSize, number> = { compact: 360, regular: 400, large: 480 };
const HEIGHT: Record<AlarmSize, number> = { compact: 64, regular: 240, large: 272 };
const GAP = 8;
/** The room around a window's stack. */
export const EDGE = 12;

/** The screens `r` shows on: every one, Desk's, or the one in use when it
 *  first showed (`chosen`); Desk's when that one is gone. */
const screensOf = (r: Ringing, screens: Screens, chosen: ReadonlyMap<string, string>): string[] => {
  const desk = screens.desk ?? screens.screens[0];
  const kept = chosen.get(r.id);
  const one = r.screen === "active" && kept && screens.screens.includes(kept) ? kept : desk;
  return (r.screen === "every" ? screens.screens : one ? [one] : []).filter((s) => screens.screens.includes(s));
};

/** The screen each alarm shown on the screen in use keeps: the one it
 *  first showed on, else the pointer's now. */
export const chooseScreens = (alarms: readonly Ringing[], screens: Screens, chosen: ReadonlyMap<string, string>): Map<string, string> =>
  new Map(
    alarms.flatMap((r) => {
      const screen = r.screen === "active" ? (chosen.get(r.id) ?? screens.active ?? screens.desk) : null;
      return screen ? [[r.id, screen] as const] : [];
    }),
  );

/** The windows `alarms` show in, one at each position on each screen, and
 *  what each shows: each as tall as its window measured what it shows
 *  (`fitted`), else as tall as that should be. */
export const plan = (
  alarms: readonly Ringing[],
  screens: Screens,
  chosen: ReadonlyMap<string, string>,
  fitted: ReadonlyMap<string, AlarmFit> = new Map(),
): { shown: Shown[]; told: Map<string, Ringing[]> } => {
  const told = new Map<string, Ringing[]>();
  const where = new Map<string, Pick<Shown, "position" | "screen">>();
  for (const r of alarms) {
    for (const screen of screensOf(r, screens, chosen)) {
      const label = `${ALARM_PREFIX}${r.position}-${screens.screens.indexOf(screen)}`;
      told.set(label, [...(told.get(label) ?? []), r]);
      where.set(label, { position: r.position, screen });
    }
  }
  const shown = [...told].map(([label, shows]) => ({
    label,
    position: where.get(label)!.position,
    screen: where.get(label)!.screen,
    width: Math.max(...shows.map((r) => WIDTH[r.size])),
    height: fitted.get(label)?.fits === fitsOf(shows) ? fitted.get(label)!.height : EDGE * 2 + shows.reduce((h, r) => h + HEIGHT[r.size], 0) + GAP * (shows.length - 1),
    overFullScreen: shows.some((r) => r.overFullScreen),
  }));
  return { shown, told };
};
