import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useChat } from "../chat/store";
import { useMinute } from "../floor/RightNow";
import { Popover } from "../ui/Popover";
import { plainError } from "../ui/plainError";
import { SegRadios } from "../ui/Segmented";
import type { Calendar, Occurrence } from "./api";
import { AddCalendar } from "./AddCalendar";
import { AgendaList } from "./AgendaList";
import { CalendarList } from "./Aside";
import { EventForm, type Notice } from "./EventForm";
import { EventPopover } from "./EventPopover";
import { draftAt, rangeText, todayIn, wall, type Day, type Draft, type Mode } from "./layout";
import { Chevron, MiniMonth } from "./MiniMonth";
import { MonthGrid } from "./MonthGrid";
import {
  calendarsHub,
  calendarsIn,
  goBy,
  goTo,
  goToday,
  READ_EVERY_MS,
  readAll,
  readCalendars,
  readWindow,
  setMode,
  shownNow,
  shownOccurrences,
  toggleFree,
  useCalendars,
  viewerZone,
} from "./store";
import { WeekGrid } from "./WeekGrid";
import "../styles/calendars.css";

const MODES: readonly (readonly [Mode, string])[] = [
  ["day", "Day"],
  ["week", "Week"],
  ["month", "Month"],
  ["agenda", "Agenda"],
];
const STEP_NAME: Record<Mode, string> = { day: "day", week: "week", month: "month", agenda: "week" };

type Opening = { kind: "event"; occurrence: Occurrence; from: HTMLElement } | { kind: "new"; draft: Draft; from: HTMLElement | null };
/** What the popover shows, numbered so each opening starts afresh. */
type Opened = Opening & { n: number };

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** What was just done, beside the grid, with Undo where it can be taken back. */
function NoticeLine({ notice, onChange }: { notice: Notice; onChange: (n: Notice | null) => void }) {
  const { said, undo } = notice;
  return (
    <div className="cal-done cal-said" role="status">
      <span>{said}</span>
      {undo && (
        <button
          type="button"
          className="btn btn-sm"
          onClick={() =>
            void undo().then(
              () => onChange(null),
              (e: unknown) => onChange({ said: plainError(e), undo: null }),
            )
          }
        >
          Undo
        </button>
      )}
      <button type="button" className="icon-btn-sm" aria-label="Dismiss" onClick={() => onChange(null)}>
        <CloseIcon />
      </button>
    </div>
  );
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "7 calendars from 4 places": the calendars ticked in a view, and how
 *  many places they come from. */
export const countText = (calendars: readonly Calendar[]): string => {
  const ticked = calendars.filter((c) => c.shown);
  return `${plural(ticked.length, "calendar", "calendars")} from ${plural(new Set(ticked.map((c) => c.group)).size, "place", "places")}`;
};

/** Where + New event starts: the next hour today, else 09:00 on the first
 *  day shown, or the day itself when it is shown. */
const newAt = (days: readonly Day[], anchor: Day, today: Day, now: number, zone: string): Draft => {
  const day = days.includes(today) ? today : days.includes(anchor) ? anchor : days[0]!;
  return draftAt(day, day === today ? Math.min(23 * 60, (Math.floor(wall(now, zone).minutes / 60) + 1) * 60) : 9 * 60);
};

/** Calendars, in the main area: the view open (Everything or a saved one)
 *  as a day, week, month or agenda, with the aside's month and calendars,
 *  free time, event details and new events. */
export function CalendarsView() {
  const hub = useChat((s) => calendarsHub(s)?.id);
  const zone = viewerZone();
  const now = useMinute();
  const today = todayIn(now, zone);
  const mode = useCalendars((s) => s.mode);
  const anchor = useCalendars((s) => s.anchor);
  const open = useCalendars((s) => s.open);
  const free = useCalendars((s) => s.free);
  const all = useCalendars((s) => s.calendars);
  const views = useCalendars((s) => s.views);
  const problem = useCalendars((s) => s.problem);
  const adding = useCalendars((s) => s.adding);
  const known = useCalendars((s) => s.listed);
  const { days, key } = shownNow({ mode, anchor, open }, zone);
  const held = useCalendars((s) => s.windows[key]);
  const slots = useCalendars((s) => (free ? (s.slots[key] ?? null) : null));
  const [opened, setOpened] = useState<Opened | null>(null);
  const openings = useRef(0);
  const openPop = (o: Opening) => setOpened({ ...o, n: ++openings.current });
  const [notice, setNotice] = useState<Notice | null>(null);
  const [ghost, setGhost] = useState<HTMLElement | null>(null);
  const ghostRef = useCallback((el: HTMLElement | null) => setGhost(el), []);

  const inView = useMemo(() => calendarsIn({ calendars: all, views, open }), [all, views, open]);
  const byId = useMemo(() => new Map(all.map((c) => [c.id, c])), [all]);
  const occurrences = useMemo(() => shownOccurrences(held?.occurrences ?? [], inView), [held, inView]);
  const writable = all.filter((c) => c.writable && c.source.kind === "desk");

  useEffect(() => {
    if (hub) void readWindow();
  }, [hub, key]);
  useEffect(() => {
    setOpened(null);
    setNotice(null);
  }, [key, mode]);
  useEffect(() => {
    if (!hub) return;
    void readCalendars().catch((e: unknown) => console.warn("couldn’t read your calendars:", e));
    const read = () => void readAll();
    const every = setInterval(read, READ_EVERY_MS);
    window.addEventListener("focus", read);
    return () => {
      clearInterval(every);
      window.removeEventListener("focus", read);
    };
  }, [hub]);

  if (!hub)
    return (
      <main className="room calendars-view calendars-empty" aria-label="Calendars">
        <h1 className="display-lg">Calendars</h1>
        <p className="muted">Calendars show once Desk’s own hub is running and up to date.</p>
      </main>
    );

  const close = () => setOpened(null);
  const name = views.find((v) => v.id === open)?.name ?? "Everything";
  const stepName = STEP_NAME[mode];
  const picked = opened?.kind === "event" ? opened.occurrence.key : null;
  const onEvent = (occurrence: Occurrence, from: HTMLElement) => openPop({ kind: "event", occurrence, from });
  const onSlot = (day: Day, minutes: number | null, from: HTMLElement | null) => openPop({ kind: "new", draft: draftAt(day, minutes), from });
  const live = opened?.kind === "event" ? occurrences.find((o) => o.key === opened.occurrence.key) : undefined;
  const anchorEl = opened ? (opened.from ?? ghost) : null;
  // A new event started on an empty slot is anchored on its ghost, which
  // follows the draft only while it stays a timed event on that day.
  const followDraft = (draft: Draft) => {
    if (opened?.kind !== "new" || (!opened.from && (draft.allDay || draft.from !== opened.draft.from))) return;
    setOpened({ ...opened, draft });
  };
  const pop = !opened ? null : opened.kind === "new" ? (
    <EventForm zone={zone} writable={writable} draft={opened.draft} onDraft={followDraft} onClose={close} />
  ) : live ? (
    <EventPopover occurrence={live} calendar={byId.get(live.calendar)} zone={zone} onDeleted={setNotice} onClose={close} />
  ) : (
    <p className="small muted cal-pop">This event isn’t here any more: it was moved or removed meanwhile.</p>
  );
  const grid = { days, occurrences, calendars: byId, zone, picked, onEvent };

  return (
    <main className="calendars-view" aria-label="Calendars">
      <aside className="cal-aside" aria-label="Your calendars">
        <MiniMonth anchor={anchor} today={today} shown={days} onPick={goTo} />
        <CalendarList calendars={inView} problems={held?.problems ?? []} everything={open === null} />
      </aside>
      <section className="cal-main" aria-label={name}>
        <header className="cal-head">
          <div className="cal-head-title">
            <h1 className="display-md">{name}</h1>
            <span className="small faint">
              {rangeText(mode, anchor, days)} · {known ? countText(inView) : "reading your calendars…"}
            </span>
          </div>
          <span className="cal-head-gap" />
          <button type="button" className="btn btn-sm" onClick={goToday}>
            Today
          </button>
          <span className="cal-head-steps">
            <button type="button" className="icon-btn-sm" aria-label={`Previous ${stepName}`} onClick={() => goBy(-1)}>
              <Chevron back />
            </button>
            <button type="button" className="icon-btn-sm" aria-label={`Next ${stepName}`} onClick={() => goBy(1)}>
              <Chevron back={false} />
            </button>
          </span>
          <SegRadios label="View" options={MODES} value={mode} onPick={setMode} />
          <button type="button" className="btn btn-sm cal-find-free" aria-pressed={free} onClick={toggleFree}>
            Find a free time
          </button>
          <button
            type="button"
            className="btn btn-sm btn-signal"
            onClick={(e) => openPop({ kind: "new", draft: newAt(days, anchor, today, now, zone), from: e.currentTarget })}
          >
            + New event
          </button>
        </header>
        {problem && (
          <p className="small state-blocked cal-said" role="alert">
            {problem}
          </p>
        )}
        {notice && <NoticeLine notice={notice} onChange={setNotice} />}
        {held?.cut && <p className="small faint cal-said">Some repeating events are left out here. Look at a shorter time to see them all.</p>}
        {free && slots?.length === 0 && <p className="small faint cal-said">No free hour in working hours on these days.</p>}
        {(mode === "day" || mode === "week") && (
          <WeekGrid {...grid} now={now} today={today} slots={slots} ghost={opened?.kind === "new" && !opened.from ? opened.draft : null} ghostRef={ghostRef} onSlot={onSlot} />
        )}
        {mode === "month" && (
          <MonthGrid
            {...grid}
            anchor={anchor}
            today={today}
            onSlot={onSlot}
            onDay={(day) => {
              goTo(day);
              setMode("day");
            }}
          />
        )}
        {mode === "agenda" && <AgendaList {...grid} />}
      </section>
      {opened && anchorEl && (
        <Popover
          key={opened.n}
          label={opened.kind === "event" ? "Event details" : "New event"}
          from={anchorEl}
          onClose={close}
          className="cal-popover"
        >
          {pop}
          <button type="button" className="icon-btn-sm cal-pop-close" aria-label="Close" onClick={close}>
            <CloseIcon />
          </button>
        </Popover>
      )}
      {adding && <AddCalendar pane={adding} />}
    </main>
  );
}
