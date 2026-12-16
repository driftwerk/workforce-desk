import { useEffect, useMemo, useRef, useState } from "react";
import { useDesk } from "../hub/store";
import { focusMainWindow, invoke, subscribe } from "../platform";
import { openAgent } from "../rooms/AgentPanel";
import { useTheme } from "../theme/store";
import { conduct } from "./ring";
import { dismiss, restoreAlarms, snooze, useAlarms, wake } from "./store";
import { chooseScreens, onAlarmAction, onAlarmFit, onAlarmReady, plan, sendAlarmState, type AlarmAction, type AlarmFit, type AlarmItem, type Screens } from "./window";

/** What the popups show: each alarm ringing, then each snoozed, newest
 *  first. */
const itemsOf = (s: ReturnType<typeof useAlarms.getState>): AlarmItem[] => [
  ...s.ringing.map((alarm) => ({ kind: "ringing" as const, alarm })),
  ...s.snoozed.toReversed().map(({ alarm, due }) => ({ kind: "snoozed" as const, alarm, due })),
];

/** What each popup asks of its alarm. */
const answer = ({ id, act }: AlarmAction): void => {
  if (act === "snooze") snooze(id);
  else if (act === "dismiss") dismiss(id);
  else if (act === "wake") wake(id);
  else {
    const r = useAlarms.getState().ringing.find((x) => x.id === id);
    if (r) {
      void focusMainWindow().catch(() => undefined);
      openAgent(r.agentKey);
    }
  }
};

/** Alarms, from the main window: what rang and was snoozed taken up again,
 *  the one that should be sounding sounding, and each popup shown where
 *  its alarms say, told what it shows and answered. */
export function Alarms() {
  const ringing = useAlarms((s) => s.ringing);
  const snoozed = useAlarms((s) => s.snoozed);
  const items = useMemo(() => itemsOf({ ringing, snoozed }), [ringing, snoozed]);
  const theme = useTheme();
  const [fitted, setFitted] = useState<ReadonlyMap<string, AlarmFit>>(new Map());
  const told = useRef(new Map<string, AlarmItem[]>());
  const chosen = useRef(new Map<string, string>());
  const placing = useRef(Promise.resolve());
  const themed = useRef(theme);
  themed.current = theme;

  useEffect(() => restoreAlarms(), []);
  useEffect(() => conduct(), []);
  useEffect(() => {
    placing.current = placing.current
      .then(async () => {
        const screens = items.length ? await invoke<Screens>("alarm_screens") : { screens: [], desk: null, active: null };
        chosen.current = chooseScreens(items, screens, chosen.current);
        const { shown, told: now } = plan(items, screens, chosen.current, fitted);
        told.current = now;
        await invoke<void>("alarm_windows_show", { shown });
        await Promise.all([...now].map(([label, shows]) => sendAlarmState(label, { items: shows, theme: themed.current })));
      })
      .catch((e: unknown) => useDesk.getState().fail(e, { what: "showing an alarm" }));
  }, [items, fitted]);
  useEffect(() => {
    told.current.forEach((shows, label) => void sendAlarmState(label, { items: shows, theme }).catch(() => undefined));
  }, [theme]);
  useEffect(
    () => subscribe(onAlarmReady((label) => void sendAlarmState(label, { items: told.current.get(label) ?? [], theme: themed.current }).catch(() => undefined))),
    [],
  );
  useEffect(() => subscribe(onAlarmAction(answer)), []);
  useEffect(
    () =>
      subscribe(
        onAlarmFit((fit) =>
          setFitted((was) => {
            const had = was.get(fit.label);
            return had?.fits === fit.fits && had.height === fit.height ? was : new Map(was).set(fit.label, fit);
          }),
        ),
      ),
    [],
  );
  useEffect(() => () => void invoke<void>("alarm_windows_show", { shown: [] }).catch(() => undefined), []);
  return null;
}
