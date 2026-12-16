import { emitTo } from "@tauri-apps/api/event";
import { listen } from "../platform";
import type { Theme } from "../theme/tokens";
import type { AlarmPosition, AlarmSize, Ringing } from "./alarm";

/** What each alarm window's label starts with: their capability names it. */
export const ALARM_PREFIX = "alarm-";

export const isAlarmWindow = (label: string): boolean => label.startsWith(ALARM_PREFIX);

/** One thing an alarm window shows: an alarm ringing (or missed), or one
 *  snoozed until `due`. */
export type AlarmItem = { kind: "ringing"; alarm: Ringing } | { kind: "snoozed"; alarm: Ringing; due: number };

/** What the main window tells one alarm window: what it shows, newest
 *  first, in which theme. */
export interface AlarmState {
  items: AlarmItem[];
  theme: Theme;
}

/** What a popup asks of one alarm: snooze or dismiss it, ring it now
 *  (snoozed), or open its agent in Desk. */
export interface AlarmAction {
  id: string;
  act: "snooze" | "dismiss" | "wake" | "open";
}

export const sendAlarmState = (label: string, state: AlarmState): Promise<void> => emitTo(label, "alarm-state", state);
export const onAlarmState = (f: (state: AlarmState) => void) => listen<AlarmState>("alarm-state", (e) => f(e.payload));

/** The window `label` is listening, and wants to be told. */
export const alarmReady = (label: string): Promise<void> => emitTo("main", "alarm-ready", label);
export const onAlarmReady = (f: (label: string) => void) => listen<string>("alarm-ready", (e) => f(e.payload));

/** How tall one window's stack of `items` is (`fits`), as the window
 *  measures it. */
export interface AlarmFit {
  label: string;
  fits: string;
  height: number;
}

/** What one window shows, as its measured height holds for. */
export const fitsOf = (items: readonly AlarmItem[]): string => items.map((i) => `${i.kind}:${i.alarm.id}:${i.alarm.size}:${i.alarm.at}`).join("|");

export const tellFit = (fit: AlarmFit): Promise<void> => emitTo("main", "alarm-fit", fit);
export const onAlarmFit = (f: (fit: AlarmFit) => void) => listen<AlarmFit>("alarm-fit", (e) => f(e.payload));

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
const PILL = 48;
const GAP = 8;
/** The room around a window's stack. */
export const EDGE = 12;

const heightOf = (item: AlarmItem): number => (item.kind === "snoozed" ? PILL : HEIGHT[item.alarm.size]);

/** The screens `item` shows on: every one, Desk's, or the one in use when
 *  it first showed (`chosen`); Desk's when that one is gone. */
const screensOf = (item: AlarmItem, screens: Screens, chosen: ReadonlyMap<string, string>): string[] => {
  const desk = screens.desk ?? screens.screens[0];
  const kept = chosen.get(item.alarm.id);
  const one = item.alarm.screen === "active" && kept && screens.screens.includes(kept) ? kept : desk;
  return (item.alarm.screen === "every" ? screens.screens : one ? [one] : []).filter((s) => screens.screens.includes(s));
};

/** The screen each alarm shown on the screen in use keeps: the one it
 *  first showed on, else the pointer's now. */
export const chooseScreens = (items: readonly AlarmItem[], screens: Screens, chosen: ReadonlyMap<string, string>): Map<string, string> =>
  new Map(
    items.flatMap((i) => {
      const screen = i.alarm.screen === "active" ? (chosen.get(i.alarm.id) ?? screens.active ?? screens.desk) : null;
      return screen ? [[i.alarm.id, screen] as const] : [];
    }),
  );

/** The windows `items` show in, one at each position on each screen, and
 *  what each shows: each as tall as its window measured what it shows
 *  (`fitted`), else as tall as that should be. */
export const plan = (
  items: readonly AlarmItem[],
  screens: Screens,
  chosen: ReadonlyMap<string, string>,
  fitted: ReadonlyMap<string, AlarmFit> = new Map(),
): { shown: Shown[]; told: Map<string, AlarmItem[]> } => {
  const told = new Map<string, AlarmItem[]>();
  const where = new Map<string, Pick<Shown, "position" | "screen">>();
  for (const item of items) {
    for (const screen of screensOf(item, screens, chosen)) {
      const label = `${ALARM_PREFIX}${item.alarm.position}-${screens.screens.indexOf(screen)}`;
      told.set(label, [...(told.get(label) ?? []), item]);
      where.set(label, { position: item.alarm.position, screen });
    }
  }
  const shown = [...told].map(([label, shows]) => ({
    label,
    position: where.get(label)!.position,
    screen: where.get(label)!.screen,
    width: Math.max(...shows.map((i) => WIDTH[i.alarm.size])),
    height:
      fitted.get(label)?.fits === fitsOf(shows) ? fitted.get(label)!.height : EDGE * 2 + shows.reduce((h, i) => h + heightOf(i), 0) + GAP * (shows.length - 1),
    overFullScreen: shows.some((i) => i.alarm.overFullScreen),
  }));
  return { shown, told };
};
