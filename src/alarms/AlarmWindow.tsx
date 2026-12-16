import { useEffect, useState } from "react";
import { subscribe } from "../platform";
import "../styles/alarms.css";
import { useToldTheme } from "../theme/told";
import { snoozesLeft, type Ringing } from "./alarm";
import { alarmReady, askAlarm, onAlarmState } from "./window";

const REMINDER_OPENING = /^\u{1f514}\s*Reminder:\s*/u;

/** What an alarm's card says: a reminder's message without its bell, which
 *  the card's heading says already. */
export const shownText = (r: Ringing): string => (r.kind === "reminder" ? r.text.replace(REMINDER_OPENING, "") : r.text);

/** A length of minutes, as a button says it. */
export const minutesLabel = (minutes: number): string =>
  minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} hr` : `${minutes} min`;

function Card({ r }: { r: Ringing }) {
  const left = snoozesLeft(r);
  const kind = r.kind === "reminder" ? "Reminder" : "Scheduled job";
  return (
    <article className="alarm-card" aria-label={`${kind} from ${r.agent}`}>
      <header className="alarm-head">
        <span className="alarm-kind">
          {r.agent} · {kind}
        </span>
        {r.kind === "job" && <span className="alarm-name faint">{r.name}</span>}
      </header>
      <p className="alarm-text">{shownText(r)}</p>
      <footer className="alarm-actions">
        {left > 0 ? (
          <button
            type="button"
            className="btn"
            aria-label={`Snooze for ${minutesLabel(r.snoozeMinutes)}, ${left} left`}
            onClick={() => void askAlarm({ id: r.id, act: "snooze" })}
          >
            Snooze {minutesLabel(r.snoozeMinutes)}
            <span className="alarm-left faint"> · {left} left</span>
          </button>
        ) : (
          <span className="alarm-left faint">No snoozes left</span>
        )}
        <button type="button" className="btn btn-signal" onClick={() => void askAlarm({ id: r.id, act: "dismiss" })}>
          Dismiss
        </button>
      </footer>
    </article>
  );
}

/** The whole of the alarm popup's own window: each alarm ringing, newest
 *  first, with Snooze while it has snoozes left and Dismiss, in the theme
 *  the main window says. Shown once it has first been told. */
export function AlarmWindow() {
  const [ringing, setRinging] = useState<Ringing[] | null>(null);
  const wear = useToldTheme();
  useEffect(() => {
    const listening = onAlarmState((next) => {
      setRinging(next.ringing);
      wear(next.theme);
    });
    void listening.then(() => alarmReady()).catch(() => undefined);
    return subscribe(listening);
  }, []);

  return (
    ringing && (
      <main className="alarm-window" aria-label="Alarms" aria-live="assertive">
        {ringing.map((r) => (
          <Card key={`${r.id}@${r.at}`} r={r} />
        ))}
      </main>
    )
  );
}
