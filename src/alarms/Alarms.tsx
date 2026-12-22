import { useEffect, useRef, useState } from "react";
import { useDesk } from "../hub/store";
import { focusMainWindow, invoke, subscribe } from "../platform";
import { openAgent } from "../rooms/AgentPanel";
import { useTheme } from "../theme/store";
import type { Ringing } from "./alarm";
import { answer, told } from "../notices/sync";
import { actOnNeed } from "../needs/store";
import { openNotice } from "./open";
import { conduct } from "./ring";
import { restoreAlarms, snooze, useAlarms } from "./store";
import { chooseScreens, onAlarmAction, onAlarmFit, onAlarmReady, plan, sendAlarmState, type AlarmAction, type AlarmFit, type Screens } from "./window";

/** Opens what `r` is about: a notification where it says, which answers
 *  it; else its agent's conversation, telling a reminder's hub it was
 *  opened. */
const open = (r: Ringing): void => {
  if (r.notice) {
    const { hubId, needs } = r.notice;
    openNotice({ agentKey: r.agentKey, messageId: r.notice.messageId, open: r.notice.open, ...(needs ? { needs: { hubId, id: needs } } : {}) });
    return answer(r.id, "opened");
  }
  void focusMainWindow().catch(() => undefined);
  openAgent(r.agentKey);
  told(r, "opened");
};

/** What each popup asks of its alarm. */
const asked = ({ id, act }: AlarmAction): void => {
  if (act === "snooze") return snooze(id);
  if (act === "dismiss") return answer(id, "dismissed");
  const r = useAlarms.getState().ringing.find((x) => x.id === id);
  if (!r) return;
  if (act === "open") return open(r);
  const notice = r.notice;
  if (!notice?.needs) return;
  answer(id, "dismissed");
  actOnNeed(notice.hubId, notice.needs, { act: "snooze", until: "hour" }).catch((e: unknown) => useDesk.getState().fail(e, { what: "snoozing what needs you" }));
};

/** Alarms, from the main window: what rang and was snoozed taken up again,
 *  the one that should be sounding sounding, and each popup shown where
 *  its alarms say, told what it shows and answered. */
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
        const screens = ringing.length ? await invoke<Screens>("alarm_screens") : { screens: [], desk: null, active: null };
        chosen.current = chooseScreens(ringing, screens, chosen.current);
        const { shown, told: now } = plan(ringing, screens, chosen.current, fitted);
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
