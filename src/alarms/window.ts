import { emitTo } from "@tauri-apps/api/event";
import { listen } from "../platform";
import type { Theme } from "../theme/tokens";
import type { Ringing } from "./alarm";

/** The alarm popup's own window's label: its capability names it. */
export const ALARM_WINDOW = "alarm";

/** What the main window tells the popup: what rings, newest first, in
 *  which theme. */
export interface AlarmState {
  ringing: Ringing[];
  theme: Theme;
}

/** What the popup asks of one alarm. */
export interface AlarmAction {
  id: string;
  act: "snooze" | "dismiss";
}

export const sendAlarmState = (state: AlarmState): Promise<void> => emitTo(ALARM_WINDOW, "alarm-state", state);
export const onAlarmState = (f: (state: AlarmState) => void) => listen<AlarmState>("alarm-state", (e) => f(e.payload));

/** The popup is listening, and wants to be told. */
export const alarmReady = (): Promise<void> => emitTo("main", "alarm-ready", null);
export const onAlarmReady = (f: () => void) => listen<null>("alarm-ready", () => f());

export const askAlarm = (action: AlarmAction): Promise<void> => emitTo("main", "alarm-action", action);
export const onAlarmAction = (f: (action: AlarmAction) => void) => listen<AlarmAction>("alarm-action", (e) => f(e.payload));

/** How many alarms the popup shows at once; more scroll. */
export const SHOWN = 3;
const CARD = 132;
const GAP = 8;
const EDGE = 12;

/** The popup's height for `count` alarms, in points. */
export const heightFor = (count: number): number => {
  const shown = Math.min(Math.max(count, 1), SHOWN);
  return EDGE * 2 + shown * CARD + (shown - 1) * GAP;
};
