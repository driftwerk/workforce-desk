import { useEffect, useRef, useState } from "react";
import { useDesk } from "../hub/store";
import { invoke, subscribe } from "../platform";
import { useTheme } from "../theme/store";
import { frontOf, partsOf, type Ringing } from "./alarm";
import { answer, told } from "../notices/sync";
import { actOnNeed } from "../needs/store";
import { openRinging } from "./open";
import { conduct } from "./ring";
import { restoreAlarms, snooze, takeDown, useAlarms } from "./store";
import { chooseScreens, onAlarmAction, onAlarmFit, onAlarmReady, plan, sendAlarmState, type AlarmAction, type AlarmFit, type Screens } from "./window";

/** Opens what `r`, one popup or one part of one, is about, taking it down
 *  at once: its hub is told it was opened, or dismissed when what it is
 *  about is gone, which opens nothing. */
const open = (r: Ringing): void => {
  takeDown((x) => x.id === r.id);
  void openRinging(r).then((went) => told(r, went ? "opened" : "dismissed"));
};

/** What each popup asks of its alarm. */
const asked = ({ id, act, part }: AlarmAction): void => {
  if (act === "snooze") return snooze(id);
  if (act === "dismiss") return answer(id, "dismissed");
  const r = useAlarms.getState().ringing.find((x) => x.id === id);
  if (!r) return;
  if (act === "open") {
    const opened = part ? partsOf(r).find((p) => p.id === part) : r.together ? undefined : r;
    return opened && open(opened);
  }
  const notice = r.notice;
  if (!notice?.needs) return;
  answer(id, "dismissed");
  actOnNeed(notice.hubId, notice.needs, { act: "snooze", until: "hour" }).catch((e: unknown) => useDesk.getState().fail(e, { what: "snoozing what needs you" }));
};

/** Alarms, from the main window: what rang and was snoozed taken up again,
 *  the one that should be sounding sounding, and one popup shown of all that
 *  is up, where it says, told what it shows and answered. */
export function Alarms() {
  const ringing = useAlarms((s) => s.ringing);
  const theme = useTheme();
  const [fitted, setFitted] = useState<ReadonlyMap<string, AlarmFit>>(new Map());
  const told = useRef(new Map<string, Ringing[]>());
  const chosen = useRef(new Map<string, string>());
  const placing = useRef(Promise.resolve());
  const themed = useRef(theme);
  themed.current = theme;

  useEffect(() => restoreAlarms(), []);
  useEffect(() => conduct(), []);
  useEffect(() => {
    placing.current = placing.current
      .then(async () => {
        const front = frontOf(ringing);
        const screens = front.length ? await invoke<Screens>("alarm_screens") : { screens: [], desk: null, active: null };
        chosen.current = chooseScreens(front, screens, chosen.current);
        const { shown, told: now } = plan(front, screens, chosen.current, fitted);
        told.current = now;
        await invoke<void>("alarm_windows_show", { shown });
        await Promise.all([...now].map(([label, alarms]) => sendAlarmState(label, { alarms, theme: themed.current })));
      })
      .catch((e: unknown) => useDesk.getState().fail(e, { what: "showing an alarm" }));
  }, [ringing, fitted]);
  useEffect(() => {
    told.current.forEach((alarms, label) => void sendAlarmState(label, { alarms, theme }).catch(() => undefined));
  }, [theme]);
  useEffect(
    () => subscribe(onAlarmReady((label) => void sendAlarmState(label, { alarms: told.current.get(label) ?? [], theme: themed.current }).catch(() => undefined))),
    [],
  );
  useEffect(() => subscribe(onAlarmAction(asked)), []);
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
