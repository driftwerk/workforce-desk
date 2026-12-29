import { useEffect, useRef, useState, type RefObject } from "react";
import { sender } from "../chat/types";
import { clock } from "../floor/time";
import { thisWindow } from "../grids/windows";
import { subscribe } from "../platform";
import "../styles/alarms.css";
import { useToldTheme } from "../theme/told";
import { KIND_LABEL } from "../needs/words";
import { Mark } from "../ui/Mark";
import { minutesLabel, noteOf, snoozesLeft, soundsUntil, titleOf, TONE_LABEL, type Ringing, type RingingNotice } from "./alarm";
import { alarmReady, askAlarm, cardsOf, EDGE, fitsOf, onAlarmState, tellCards, tellFit, type AlarmAction } from "./window";

/** How long after its sound's time is up an unanswered alarm shows as
 *  missed: its last ring, words and all, has played out. */
export const MISSED_AFTER_MS = 30_000;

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

const act = (id: string, a: AlarmAction["act"], part?: string) => () => void askAlarm({ id, act: a, ...(part ? { part } : {}) });

/** The ringing card's state: ringing with snoozes, ringing the last time,
 *  or missed (rung out, never answered). */
export const stateOf = (r: Ringing, now: number): "ringing" | "last" | "missed" =>
  now >= soundsUntil(r) + MISSED_AFTER_MS ? "missed" : r.snoozes > 0 && snoozesLeft(r) === 0 ? "last" : "ringing";

/** A notification's web address as its card shows it, before Open goes
 *  there: whole, but for an `https://` in front. */
export const addressOf = (url: string): string => url.trim().replace(/^https:\/\//i, "");

/** What you hear of a notification, which sounds once. */
export const soundOnce = (r: Ringing): string =>
  r.sound === "silent" ? "Silent" : `${r.sound === "voice" ? `${r.agent} says it` : TONE_LABEL[r.tone].name} · once`;

/** What `r`'s card says of the rest that waits behind it. */
export const moreSaid = (r: Ringing): string => `${r.more} more for you. Answer this to see ${r.more === 1 ? "it" : "them"}.`;

const More = ({ r }: { r: Ringing }) => (r.more ? <div className="pop-more small muted">{moreSaid(r)}</div> : null);

/** The same, on a compact card's one line. */
const plusMore = (r: Ringing): string => (r.more ? ` · +${r.more} more` : "");

/** An agent's notification: Open (where it says) and Dismiss, no snooze;
 *  for an item of your Needs you list, Answer, Snooze 1 hr (the item) and
 *  Dismiss (the popup), with its kind. It sounds once, then waits silent. */
function NotificationCard({ r, notice, now }: { r: Ringing; notice: RingingNotice; now: number }) {
  const title = titleOf(r);
  const note = noteOf(r);
  const sounding = now < soundsUntil(r) + MISSED_AFTER_MS;
  const url = notice.open && "url" in notice.open ? notice.open.url : null;
  const from = sender(r.agent, r.hub);
  const said = `${from} · ${notice.needs ? "Needs you" : "notification"}`;
  const look = `pop ${r.size}${notice.important ? " important" : ""}`;
  const important = notice.needsKind ? (
    <span className={`chip${notice.important ? " warn" : ""}`}>{KIND_LABEL[notice.needsKind]}</span>
  ) : (
    notice.important && <span className="chip warn">Important</span>
  );
  const compact = r.size === "compact";
  const open = (
    <button type="button" className={`btn ${notice.important ? "btn-blocked" : "btn-signal"}`} onClick={act(r.id, "open")} title={url ?? undefined}>
      {notice.needs ? "Answer" : "Open"}
    </button>
  );
  const later = notice.needs && (
    <button type="button" className="btn" onClick={act(r.id, "snooze_item")}>
      Snooze 1 hr
    </button>
  );
  const dismiss = (
    <button type="button" className="btn" onClick={act(r.id, "dismiss")} aria-label={compact ? "Dismiss" : undefined}>
      {compact ? "✕" : "Dismiss"}
    </button>
  );
  if (compact)
    return (
      <article className={look} aria-label={`${from}: ${title}`}>
        <span className={sounding ? "ringing" : ""}>
          <Mark name={r.agent} size="sm" />
        </span>
        <div className="pop-body">
          <b className="pop-line">{title}</b>
          <span className="tiny faint">
            {said}
            {plusMore(r)} {important}
          </span>
        </div>
        {open}
        {dismiss}
      </article>
    );
  return (
    <article className={look} aria-label={`${from}: ${title}`}>
      <div className="pop-head">
        <span className={`pop-icon${sounding ? " ringing" : ""}`} aria-hidden>
          🔔︎
        </span>
        <div className="pop-body">
          <span className="pop-who">
            <Mark name={r.agent} size="xs" />
            {said}
            {important}
          </span>
          <div className="pop-title">{title}</div>
          {note && <div className="muted pop-note">{note}</div>}
        </div>
      </div>
      {url && (
        <div className="pop-open">
          <span className="dot" aria-hidden />
          <span className="pop-line">{addressOf(url)}</span>
          <span className="tiny">{soundOnce(r)}</span>
        </div>
      )}
      <More r={r} />
      <div className="pop-actions">
        {open}
        {later}
        {dismiss}
      </div>
    </article>
  );
}

/** Desk's own word of what waits on you somewhere, or answered you there:
 *  Open (the place) and Dismiss. It sounds once, then waits silent. */
function HeadsUpCard({ r, now }: { r: Ringing; now: number }) {
  const title = titleOf(r);
  const note = noteOf(r);
  const sounding = now < soundsUntil(r) + MISSED_AFTER_MS;
  return (
    <article className={`pop ${r.size === "compact" ? "regular" : r.size}`} aria-label={`${r.agent}: ${title}`}>
      <div className="pop-head">
        <span className={`pop-icon${sounding ? " ringing" : ""}`} aria-hidden>
          🔔︎
        </span>
        <div className="pop-body">
          <span className="pop-who">
            <Mark name={r.agent} size="xs" />
            {r.agent}
          </span>
          <div className="pop-title">{title}</div>
          {note && <div className="muted pop-note">{note}</div>}
        </div>
      </div>
      <More r={r} />
      <div className="pop-actions">
        <button type="button" className="btn btn-signal" onClick={act(r.id, "open")}>
          Open
        </button>
        <button type="button" className="btn" onClick={act(r.id, "dismiss")}>
          Dismiss
        </button>
      </div>
    </article>
  );
}

/** What pops up as one: what came close together, or what came while Desk
 *  was away, newest first, each by its title, which opens it; Dismiss takes
 *  down all. It stands as tall however many there are, and scrolls. */
function TogetherCard({ r, parts, now }: { r: Ringing; parts: readonly Ringing[]; now: number }) {
  const sounding = now < soundsUntil(r) + MISSED_AFTER_MS;
  return (
    <article className={`pop ${r.size === "compact" ? "regular" : r.size}`} aria-label={r.name}>
      <div className="pop-head">
        <span className={`pop-icon${sounding ? " ringing" : ""}`} aria-hidden>
          🔔︎
        </span>
        <div className="pop-body">
          <div className="pop-title">{r.name}</div>
        </div>
      </div>
      <ul className="pop-parts" aria-label="What needs you">
        {parts.map((p) => (
          <li key={p.id}>
            <button type="button" className="pop-part" onClick={act(r.id, "open", p.id)}>
              <span className="pop-line">{titleOf(p)}</span>
              <span className="tiny faint">
                {sender(p.agent, p.hub)}
                {p.notice?.needsKind && ` · ${KIND_LABEL[p.notice.needsKind]}`}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <More r={r} />
      <div className="pop-actions">
        <button type="button" className="btn" onClick={act(r.id, "dismiss")}>
          Dismiss
        </button>
      </div>
    </article>
  );
}

function RingingCard({ r, now }: { r: Ringing; now: number }) {
  if (r.together) return <TogetherCard r={r} parts={r.together.parts} now={now} />;
  if (r.notice) return <NotificationCard r={r} notice={r.notice} now={now} />;
  if (r.place) return <HeadsUpCard r={r} now={now} />;
  const state = stateOf(r, now);
  const kind = r.kind === "reminder" ? "reminder" : "scheduled job";
  const title = titleOf(r);
  const note = noteOf(r);
  const snoozes = snoozesLeft(r);
  const from = sender(r.agent, r.hub);
  const label = `${from}: ${title}`;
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
            {from} · {state === "missed" ? `missed · ${clock(r.at)}` : r.snoozes === 0 ? kind : snoozes ? `${snoozes} snooze${snoozes === 1 ? "" : "s"} left` : "no snoozes left"}
            {plusMore(r)}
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
            {from} · {state === "missed" ? `missed · ${clock(r.at)}` : kind}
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
      <More r={r} />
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

/** Calls `tell` once `els` are first laid out and each time any of them
 *  resizes, until the returned stop; never where nothing can watch. */
const watch = (tell: () => void, ...els: Element[]): (() => void) | undefined => {
  if (typeof ResizeObserver === "undefined") return;
  const watching = new ResizeObserver(tell);
  els.forEach((el) => watching.observe(el));
  return () => watching.disconnect();
};

/** Tells the main window how tall `alarms` stand in this window (`stack`)
 *  each time that changes, so the window fits them. */
function useFit(stack: RefObject<HTMLElement | null>, alarms: readonly Ringing[] | null) {
  useEffect(() => {
    const el = stack.current;
    if (!el || !alarms) return;
    const fits = fitsOf(alarms);
    return watch(() => void tellFit({ label: thisWindow(), fits, height: Math.ceil(el.getBoundingClientRect().height) + 2 * EDGE }).catch(() => undefined), el);
  }, [alarms]);
}

/** Tells Desk where the cards on `page` stand each time they move, so a
 *  click beside them goes through to what is behind the window. */
function useCards(page: RefObject<HTMLElement | null>, stack: RefObject<HTMLElement | null>, alarms: readonly Ringing[] | null) {
  useEffect(() => {
    const [el, inner] = [page.current, stack.current];
    if (!el || !inner || !alarms) return;
    return watch(() => void tellCards(cardsOf(el)).catch(() => undefined), el, inner, ...inner.children);
  }, [alarms]);
}

/** The whole of one alarm window: what rings or was missed at its spot,
 *  newest first, in the theme the main window says. Shown once it has
 *  first been told. */
export function AlarmWindow() {
  const [alarms, setAlarms] = useState<Ringing[] | null>(null);
  const [now, setNow] = useState(Date.now);
  const page = useRef<HTMLElement>(null);
  const stack = useRef<HTMLDivElement>(null);
  const wear = useToldTheme("bg");
  useFit(stack, alarms);
  useCards(page, stack, alarms);
  useEffect(() => {
    const listening = onAlarmState((next) => {
      setAlarms(next.alarms);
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
    alarms && (
      <main className="alarm-window" ref={page} aria-label="Reminders" aria-live="assertive">
        <div className="alarm-stack" ref={stack}>
          {alarms.map((r) => (
            <RingingCard key={`${r.id}@${r.at}`} r={r} now={now} />
          ))}
        </div>
      </main>
    )
  );
}
