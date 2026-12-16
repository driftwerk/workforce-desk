import { useEffect, useRef } from "react";
import { useDesk } from "../hub/store";
import { invoke, subscribe } from "../platform";
import { useTheme } from "../theme/store";
import { conduct } from "./ring";
import { dismiss, restoreAlarms, snooze, useAlarms } from "./store";
import { heightFor, onAlarmAction, onAlarmReady, sendAlarmState, type AlarmState } from "./window";

/** Shows the popup where the newest alarm says, sized for what rings, or
 *  closes it: one at a time, in order. */
const place = (() => {
  let placing = Promise.resolve();
  return (state: Pick<AlarmState, "ringing">) => {
    const newest = state.ringing[0];
    placing = placing
      .then(() =>
        newest
          ? invoke<void>("alarm_window_show", { position: newest.position, height: heightFor(state.ringing.length) })
          : invoke<void>("alarm_window_close"),
      )
      .catch((e: unknown) => useDesk.getState().fail(e, { what: "showing an alarm" }));
    return placing;
  };
})();

/** Alarms, from the main window: what rang and was snoozed taken up again, the one
 *  that should be sounding sounding, and the popup shown, told what rings
 *  and answering its Snooze and Dismiss. */
export function Alarms() {
  const ringing = useAlarms((s) => s.ringing);
  const theme = useTheme();
  const state: AlarmState = { ringing, theme };
  const told = useRef(state);
  told.current = state;

  useEffect(() => restoreAlarms(), []);
  useEffect(() => conduct(), []);
  useEffect(() => void place({ ringing }), [ringing]);
  useEffect(() => void sendAlarmState({ ringing, theme }).catch(() => undefined), [ringing, theme]);
  useEffect(() => subscribe(onAlarmReady(() => void sendAlarmState(told.current).catch(() => undefined))), []);
  useEffect(() => subscribe(onAlarmAction(({ id, act }) => (act === "snooze" ? snooze(id) : dismiss(id)))), []);
  useEffect(() => () => void place({ ringing: [] }), []);
  return null;
}
