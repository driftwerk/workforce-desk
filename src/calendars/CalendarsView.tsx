import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BatchCard } from "../chat/BatchCard";
import { useChat } from "../chat/store";
import { useMinute } from "../floor/RightNow";
import { MoreIcon } from "../groups/rows";
import { Menu, type MenuEntry } from "../ui/Menu";
import { Popover } from "../ui/Popover";
import { plainError } from "../ui/plainError";
import { SegRadios } from "../ui/Segmented";
import { useWidth } from "../ui/useWidth";
import { changeable, updating, writableOf } from "./acting";
import type { Calendar, Occurrence, Scope, When } from "./api";
import { AddCalendar } from "./AddCalendar";
import { AgendaList } from "./AgendaList";
import { CalendarList } from "./Aside";
import { placed, useDrag } from "./drag";
import { EventForm } from "./EventForm";
import { EventPopover } from "./EventPopover";
import { calColour } from "./colour";
import { draftAt, rangeText, todayIn, wall, whenText, type Day, type Draft, type Mode } from "./layout";
import { Chevron, MiniMonth } from "./MiniMonth";
import { MonthGrid } from "./MonthGrid";
import { MoveChoice } from "./MoveChoice";
import {
  calendarsHub,
  calendarsIn,
  change,
  goBy,
  goTo,
  goToday,
  READ_EVERY_MS,
  readAll,
  readCalendars,
  readWindow,
  setMode,
  setNotice,
  shownNow,
  shownOccurrences,
  toggleFree,
  undoChange,
  useCalendars,
  viewerZone,
  type Notice,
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

const glyph = (path: string): ReactNode => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <path d={path} />
  </svg>
);
const MODE_GLYPHS: Readonly<Record<Mode, ReactNode>> = {
  day: glyph("M3 2.5h10v11H3zM3 6h10"),
  week: glyph("M1.5 2.5h13v11h-13zM1.5 6h13M5.5 6v7.5M10.5 6v7.5"),
  month: glyph("M1.5 2.5h13v11h-13zM1.5 6h13M1.5 9.7h13M5.8 6v7.5M10.2 6v7.5"),
  agenda: glyph("M2 4h12M2 8h12M2 12h12"),
};

/** How much the header shows at `width` px: everything; the view switch
 *  as glyphs and Find a free time in the menu; or Today there too and New
 *  event as "+". Unmeasured, everything. */
export type HeadFit = "wide" | "compact" | "narrow";
export const headFit = (width: number | null): HeadFit => (width === null || width >= 820 ? "wide" : width >= 560 ? "compact" : "narrow");

type Opening =
  | { kind: "event"; occurrence: Occurrence; from: HTMLElement }
  | { kind: "more"; occurrences: Occurrence[]; from: HTMLElement }
  | { kind: "new"; draft: Draft; from: HTMLElement | null }
  | { kind: "move"; occurrence: Occurrence; when: When; from: HTMLElement };
/** What the popover shows, numbered so each opening starts afresh. */
type Opened = Opening & { n: number };

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** What was just done, beside the grid, with Undo where it can be taken
 *  back, or the card asking your go-ahead for it. */
function NoticeLine({ hub, notice }: { hub: string; notice: Notice }) {
  const { said, undo, card } = notice;
  const [undoing, setUndoing] = useState(false);
  const takeBack = (id: string) => {
    setUndoing(true);
    undoChange(id)
      .catch((e: unknown) => setNotice({ said: plainError(e), undo: null }))
      .finally(() => setUndoing(false));
  };
  const dismiss = (
    <button type="button" className="icon-btn-sm" aria-label="Dismiss" onClick={() => setNotice(null)}>
      <CloseIcon />
    </button>
  );
  if (card)
    return (
      <div className="cal-asking cal-said">
        <BatchCard hubId={hub} batch={card} said={said} />
        {dismiss}
      </div>
    );
  return (
    <div className="cal-done cal-said" role="status">
      <span>{said}</span>
      {undo && (
        <button type="button" className="btn btn-sm" disabled={undoing} onClick={() => takeBack(undo)}>
          Undo
        </button>
      )}
      {dismiss}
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
 *  free time, event details and new events. A new event started on an
 *  empty slot is anchored on its ghost, which follows the draft only while
 *  it stays a timed event on that day. */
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
  const notice = useCalendars((s) => s.notice);
  const moved = useCalendars((s) => s.moved);
  const [ghost, setGhost] = useState<HTMLElement | null>(null);
  const ghostRef = useCallback((el: HTMLElement | null) => setGhost(el), []);
  const [head, setHead] = useState<HTMLElement | null>(null);
  const fit = headFit(useWidth(head));
  const [tucked, setTucked] = useState<{ at: { x: number; y: number }; from: HTMLElement } | null>(null);

  const inView = useMemo(() => calendarsIn({ calendars: all, views, open }), [all, views, open]);
  const byId = useMemo(() => new Map(all.map((c) => [c.id, c])), [all]);
  const writable = writableOf(all);
  const moveTo = (o: Occurrence, when: When, scope?: Scope) =>
    void change(updating(o, { when }, scope), { key: o.key, when, done: `Moved ${o.title}.` }).catch((e: unknown) => setNotice({ said: plainError(e), undo: null }));
  const { dragged, grab, nudge, isClick } = useDrag(zone, (o, when, from) => (o.recurring ? openPop({ kind: "move", occurrence: o, when, from }) : moveTo(o, when)));
  const choosing = opened?.kind === "move" ? { key: opened.occurrence.key, when: opened.when } : null;
  const occurrences = placed(shownOccurrences(held?.occurrences ?? [], inView), moved, dragged ?? choosing);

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
      <main className="room room-empty" aria-label="Calendars">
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
  const followDraft = (draft: Draft) => {
    if (opened?.kind !== "new" || (!opened.from && (draft.allDay || draft.from !== opened.draft.from))) return;
    setOpened({ ...opened, draft });
  };
  const moving = opened?.kind === "move" ? byId.get(opened.occurrence.calendar) : undefined;
  const pop = !opened ? null : opened.kind === "new" ? (
    <EventForm zone={zone} writable={writable} draft={opened.draft} onDraft={followDraft} onClose={close} />
  ) : opened.kind === "move" ? (
    moving && (
      <MoveChoice
        occurrence={opened.occurrence}
        calendar={moving}
        onPick={(scope) => {
          moveTo(opened.occurrence, opened.when, scope);
          close();
        }}
      />
    )
  ) : opened.kind === "more" ? (
    <div className="cal-pop">
      <b className="cal-pop-title">{plural(opened.occurrences.length, "more event", "more events")}</b>
      <ul className="cal-more-list">
        {opened.occurrences.map((o) => (
          <li key={o.key} style={calColour(byId.get(o.calendar)?.colour)}>
            <button type="button" className="cal-more-item" onClick={() => openPop({ kind: "event", occurrence: o, from: opened.from })}>
              <span className="cal-dot" aria-hidden="true" />
              <span className="cal-more-title">{o.title}</span>
              <span className="small faint">{whenText(o.when, zone)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  ) : live ? (
    <EventPopover occurrence={live} calendars={byId} zone={zone} onClose={close} />
  ) : (
    <p className="small muted cal-pop">This event isn’t here any more: it was moved or removed meanwhile.</p>
  );
  const movable = (o: Occurrence) => changeable(o, byId.get(o.calendar));
  const grid = { days, occurrences, calendars: byId, zone, picked, onEvent, movable, grab, nudge, isClick, dragging: dragged?.key ?? null };
  const tuckedEntries: MenuEntry[] = [
    ...(fit === "narrow" ? [{ kind: "item" as const, label: "Today", onSelect: goToday }] : []),
    { kind: "item", label: "Find a free time", checked: free, onSelect: toggleFree },
  ];
  const popLabel = { event: "Event details", more: "More events", move: "Move a repeating event", new: "New event" } as const;

  return (
    <main className="screen" aria-label="Calendars">
      <aside className="screen-side cal-aside" aria-label="Your calendars">
        <MiniMonth anchor={anchor} today={today} shown={days} onPick={goTo} />
        <CalendarList calendars={inView} problems={held?.problems ?? []} everything={open === null} />
      </aside>
      <section className="cal-main" aria-label={name}>
        <header ref={setHead} className="screen-head cal-head" data-fit={fit}>
          <div className="cal-head-title">
            <h1 className="display-md">{name}</h1>
            <span className="small faint">
              {rangeText(mode, anchor, days)} · {known ? countText(inView) : "reading your calendars…"}
            </span>
          </div>
          <div className="cal-head-tools">
            {fit !== "narrow" && (
              <button type="button" className="btn btn-sm" onClick={goToday}>
                Today
              </button>
            )}
            <span className="cal-head-steps">
              <button type="button" className="icon-btn-sm" aria-label={`Previous ${stepName}`} onClick={() => goBy(-1)}>
                <Chevron back />
              </button>
              <button type="button" className="icon-btn-sm" aria-label={`Next ${stepName}`} onClick={() => goBy(1)}>
                <Chevron back={false} />
              </button>
            </span>
            <SegRadios label="View" options={MODES} value={mode} onPick={setMode} glyphs={fit === "wide" ? undefined : MODE_GLYPHS} />
            {fit === "wide" ? (
              <button type="button" className="btn btn-sm cal-find-free" aria-pressed={free} onClick={toggleFree}>
                Find a free time
              </button>
            ) : (
              <button
                type="button"
                className="icon-btn-sm"
                aria-label="More"
                aria-haspopup="menu"
                aria-expanded={tucked !== null}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setTucked({ at: { x: r.left, y: r.bottom + 4 }, from: e.currentTarget });
                }}
              >
                <MoreIcon />
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-signal"
              aria-label={fit === "narrow" ? "New event" : undefined}
              onClick={(e) => openPop({ kind: "new", draft: newAt(days, anchor, today, now, zone), from: e.currentTarget })}
            >
              {fit === "narrow" ? "+" : "+ New event"}
            </button>
          </div>
          {tucked && fit !== "wide" && (
            <Menu
              label="More"
              at={tucked.at}
              entries={tuckedEntries}
              onClose={(refocus) => {
                if (refocus) tucked.from.focus();
                setTucked(null);
              }}
            />
          )}
        </header>
        {problem && (
          <p className="small state-blocked cal-said" role="alert">
            {problem}
          </p>
        )}
        {notice && <NoticeLine hub={hub} notice={notice} />}
        {held?.cut && <p className="small faint cal-said">Some repeating events are left out here. Look at a shorter time to see them all.</p>}
        {free && slots?.length === 0 && <p className="small faint cal-said">No free hour in working hours on these days.</p>}
        {(mode === "day" || mode === "week") && (
          <WeekGrid
            {...grid}
            now={now}
            today={today}
            slots={slots}
            ghost={opened?.kind === "new" && !opened.from ? opened.draft : null}
            ghostRef={ghostRef}
            onSlot={onSlot}
            onMore={(hidden, from) => openPop({ kind: "more", occurrences: hidden, from })}
          />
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
          label={popLabel[opened.kind]}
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
