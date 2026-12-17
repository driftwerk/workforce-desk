import { useEffect, useRef, useState, type RefObject } from "react";
import { thisWindow } from "../grids/windows";
import { subscribe } from "../platform";
import "../styles/alarms.css";
import { useToldTheme } from "../theme/told";
import { Mark } from "../ui/Mark";
import { minutesLabel, noteOf, snoozesLeft, soundsUntil, titleOf, TONE_LABEL, type Ringing } from "./alarm";
import { alarmReady, askAlarm, EDGE, fitsOf, onAlarmState, tellFit, type AlarmAction, type AlarmItem } from "./window";

/** How long after its sound's time is up an unanswered alarm shows as
 *  missed: its last ring, words and all, has played out. */
export const MISSED_AFTER_MS = 30_000;

/** A time of day, as a popup says it. */
export const clock = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** How long is left, `m:ss`. */
export const left = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** How many times, in words. */
const times = (n: number): string => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);

/** What you hear while `r` rings. */
export const hearing = (r: Ringing): string => {
  const tone = TONE_LABEL[r.tone].name;
  return { tone, tone_then_voice: `${tone}, then ${r.agent} says it`, voice: `Saying: “${r.say}”`, silent: "Silent" }[r.sound];
};

const act = (id: string, a: AlarmAction["act"]) => () => void askAlarm({ id, act: a });

/** The ringing card's state: ringing with snoozes, ringing the last time,
 *  or missed (rung out, never answered). */
export const stateOf = (r: Ringing, now: number): "ringing" | "last" | "missed" =>
  now >= soundsUntil(r) + MISSED_AFTER_MS ? "missed" : r.snoozes > 0 && snoozesLeft(r) === 0 ? "last" : "ringing";

function RingingCard({ r, now }: { r: Ringing; now: number }) {
  const state = stateOf(r, now);
  const kind = r.kind === "reminder" ? "reminder" : "scheduled job";
  const title = titleOf(r);
  const note = noteOf(r);
  const snoozes = snoozesLeft(r);
  const label = `${r.agent}: ${title}`;
  const dismiss = (
    <button type="button" className="btn btn-signal" onClick={act(r.id, "dismiss")} aria-label={r.size === "compact" ? "Dismiss" : undefined}>
      {r.size === "compact" ? "✕" : "Dismiss"}
    </button>
  );
  const snooze = snoozes > 0 && state !== "last" && (
    <button type="button" className="btn" onClick={act(r.id, "snooze")} aria-label={`Snooze ${minutesLabel(r.snoozeMinutes)}, ${snoozes} left`}>
      {r.size === "compact" ? (
        `Snooze · ${snoozes}`
      ) : (
        <>
          Snooze {minutesLabel(r.snoozeMinutes)} <span className="chip warn">{snoozes} left</span>
        </>
      )}
    </button>
  );
  if (r.size === "compact")
    return (
      <article className={`pop compact ${state}`} aria-label={label}>
        <span className={state === "missed" ? "" : "ringing"}>
          <Mark name={r.agent} size="sm" />
        </span>
        <div className="pop-body">
          <b className="pop-line">{title}</b>
          <span className="tiny faint">
            {r.agent} · {state === "missed" ? `missed · ${clock(r.at)}` : r.snoozes === 0 ? kind : snoozes ? `${snoozes} snooze${snoozes === 1 ? "" : "s"} left` : "no snoozes left"}
          </span>
        </div>
        {snooze}
        {state === "missed" && (
          <button type="button" className="btn" onClick={act(r.id, "open")}>
            Open
          </button>
        )}
        {dismiss}
      </article>
    );
  return (
    <article className={`pop ${r.size} ${state}`} aria-label={label}>
      <div className="pop-head">
        <span className={`pop-icon ${state === "ringing" ? "ringing" : ""}`} aria-hidden>
          {state === "missed" ? "🔕︎" : "⏰︎"}
        </span>
        <div className="pop-body">
          <span className="pop-who">
            <Mark name={r.agent} size="xs" />
            {r.agent} · {state === "missed" ? `missed · ${clock(r.at)}` : kind}
            {state !== "missed" && r.snoozed > 0 && ` · snoozed ${times(r.snoozed)}`}
          </span>
          <div className="pop-title">{title}</div>
          {state === "missed" ? (
            <div className="muted">Stopped ringing at {clock(soundsUntil(r))}. It stays here, silent, until you dismiss it.</div>
          ) : (
            note && <div className="muted pop-note">{note}</div>
          )}
        </div>
      </div>
      {state !== "missed" && (
        <div className="pop-sound">
          <span className="dot" aria-hidden />
          <span className="pop-line">{state === "last" ? "No snoozes left: the last time it rings" : r.sound === "voice" || r.sound === "silent" ? hearing(r) : `Ringing: ${hearing(r)}`}</span>
          <span className="time">{r.repeatMinutes === 0 ? "once" : `${left(soundsUntil(r) - now)} left`}</span>
        </div>
      )}
      <div className="pop-actions">
        {state === "last" ? (
          <button type="button" className="btn" disabled>
            No snoozes left
          </button>
        ) : (
          snooze
        )}
        {state === "missed" && (
          <button type="button" className="btn" onClick={act(r.id, "open")}>
            Open in Desk
          </button>
        )}
        {dismiss}
      </div>
    </article>
  );
}

function SnoozedPill({ r, due }: { r: Ringing; due: number }) {
  const snoozes = snoozesLeft(r);
  return (
    <article className="pill" aria-label={`${r.agent}: ${titleOf(r)}, snoozed`}>
      <Mark name={r.agent} size="xs" />
      <span className="pop-line">
        <b>{titleOf(r)}</b>
        <span className="muted"> · back at {clock(due)}</span>
      </span>
      {r.snoozes > 0 && <span className="chip warn">{snoozes ? `${snoozes} left` : "last"}</span>}
      <button type="button" className="btn" onClick={act(r.id, "wake")}>
        Show now
      </button>
      <button type="button" className="btn" onClick={act(r.id, "dismiss")} aria-label="Dismiss">
        ✕
      </button>
    </article>
  );
}

/** Tells the main window how tall `items` stand in this window (`stack`)
 *  each time that changes, so the window fits them. */
function useFit(stack: RefObject<HTMLElement | null>, items: readonly AlarmItem[] | null) {
  useEffect(() => {
    const el = stack.current;
    if (!el || !items || typeof ResizeObserver === "undefined") return;
    const fits = fitsOf(items);
    const tell = () => void tellFit({ label: thisWindow(), fits, height: Math.ceil(el.getBoundingClientRect().height) + 2 * EDGE }).catch(() => undefined);
    const watching = new ResizeObserver(tell);
    watching.observe(el);
    return () => watching.disconnect();
  }, [items]);
}

/** The whole of one alarm window: what rings, was missed or is snoozed at
 *  its spot, newest first, in the theme the main window says. Shown once
 *  it has first been told. */
export function AlarmWindow() {
  const [items, setItems] = useState<AlarmItem[] | null>(null);
  const [now, setNow] = useState(Date.now);
  const stack = useRef<HTMLDivElement>(null);
  const wear = useToldTheme("bg");
  useFit(stack, items);
  useEffect(() => {
    const listening = onAlarmState((next) => {
      setItems(next.items);
      wear(next.theme);
    });
    void listening.then(() => alarmReady(thisWindow())).catch(() => undefined);
    return subscribe(listening);
  }, []);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  return (
    items && (
      <main className="alarm-window" aria-label="Reminders" aria-live="assertive">
        <div className="alarm-stack" ref={stack}>
          {items.map((item) =>
            item.kind === "ringing" ? <RingingCard key={`${item.alarm.id}@${item.alarm.at}`} r={item.alarm} now={now} /> : <SnoozedPill key={item.alarm.id} r={item.alarm} due={item.due} />,
          )}
        </div>
      </main>
    )
  );
}
