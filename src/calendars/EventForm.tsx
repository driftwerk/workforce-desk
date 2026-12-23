import { useId, useState } from "react";
import { radioKeys } from "../ui/Dialog";
import { SegRadios } from "../ui/Segmented";
import { creating, deleting, SCOPE_NAMES, scopesFor, updating } from "./acting";
import type { Calendar, Occurrence, Scope } from "./api";
import { calColour } from "./colour";
import { dayName, draftOf, isAllDay, sameWhen, whenOf, type Draft } from "./layout";
import { Said, useRun } from "./run";
import { change, openAdding } from "./store";

/** Where a change to an event of `calendar` goes, in words. */
export const savesTo = (calendar: Calendar | undefined): string =>
  !calendar ? "" : calendar.source.kind === "desk" ? "A Desk calendar: saves straight away." : `Asks you first, then saves to ${calendar.where}.`;

/** A new event on any calendar you can write to, or one being changed: its
 *  title, when it is, (new) which calendar and (repeating) which of its
 *  occurrences. A Desk calendar's saves straight away; any other's asks
 *  for your go-ahead on a card first. What was done can be taken back
 *  beside the grid. An event changed meanwhile shows as it is now. */
export function EventForm({
  zone,
  writable,
  draft: first,
  editing,
  onDraft,
  onClose,
}: {
  zone: string;
  /** The calendars it can go on. */
  writable: readonly Calendar[];
  draft: Draft;
  editing?: { occurrence: Occurrence; calendar: Calendar };
  onDraft?: (d: Draft) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [title, setTitle] = useState(editing?.occurrence.title ?? "");
  const [draft, setDraftState] = useState(first);
  const [calendar, setCalendar] = useState(editing?.calendar.id ?? writable[0]?.id ?? null);
  const [scope, setScope] = useState<Scope>("this");
  const [revision, setRevision] = useState(editing?.occurrence.revision);
  const { busy, said, say, run } = useRun();
  if (editing && editing.occurrence.revision !== revision) {
    setRevision(editing.occurrence.revision);
    setTitle(editing.occurrence.title);
    setDraftState(draftOf(editing.occurrence.when, zone));
    if (!busy) say("It changed meanwhile; here it is now.");
  }
  const setDraft = (d: Draft) => {
    setDraftState(d);
    onDraft?.(d);
  };
  const heading = editing ? `Change ${editing.occurrence.title}` : `New event · ${dayName(draft.from)}`;

  if (!editing && !writable.length)
    return (
      <div className="cal-form">
        <b className="cal-form-head">{heading}</b>
        <p className="small muted">None of your calendars can be written to from here yet. Start a Desk calendar, then add this to it.</p>
        <div className="cal-form-foot">
          <button type="button" className="btn btn-signal" onClick={() => openAdding("new")}>
            New Desk calendar
          </button>
        </div>
      </div>
    );

  const target = editing?.calendar ?? writable.find((c) => c.id === calendar);
  const repeating = editing?.occurrence.recurring ? scopesFor(editing.calendar).map((s) => [s, SCOPE_NAMES[s]] as const) : null;
  const eventZone = editing && !isAllDay(editing.occurrence.when) ? editing.occurrence.when.zone : undefined;
  const save = () =>
    run(async () => {
      const when = whenOf(draft, zone, eventZone);
      if ("said" in when) return say(when.said);
      if (!target) return say("Pick a calendar for it.");
      const fields = { title: title.trim(), when: when.when };
      const moved = editing && !sameWhen(when.when, editing.occurrence.when);
      await (editing
        ? change(updating(editing.occurrence, moved ? fields : { title: fields.title }, scope), { key: editing.occurrence.key, when: when.when, done: `Changed in ${target.name}.` })
        : change(creating(target.id, fields), { done: `Added to ${target.name}.` }));
      onClose();
    });
  const remove = () =>
    run(async () => {
      if (!editing) return;
      await change(deleting(editing.occurrence, scope), { done: `Deleted from ${editing.calendar.name}.` });
      onClose();
    });

  return (
    <form
      className="cal-form"
      aria-label={heading}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <b className="cal-form-head">{heading}</b>
      <input className="cal-form-title" aria-label="Title" placeholder="Add a title" value={title} disabled={busy} onChange={(e) => setTitle(e.target.value)} />
      <label className="cal-form-check small">
        <input type="checkbox" checked={draft.allDay} disabled={busy} onChange={(e) => setDraft({ ...draft, allDay: e.target.checked })} />
        All day
      </label>
      <div className="cal-form-when">
        <label className="field-stack">
          <span className="field-label">From</span>
          <span className="cal-form-pair">
            <input type="date" aria-label="From day" value={draft.from} disabled={busy} onChange={(e) => setDraft({ ...draft, from: e.target.value, to: draft.to < e.target.value ? e.target.value : draft.to })} />
            {!draft.allDay && <input type="time" aria-label="From time" step={900} value={draft.fromTime} disabled={busy} onChange={(e) => setDraft({ ...draft, fromTime: e.target.value })} />}
          </span>
        </label>
        <label className="field-stack">
          <span className="field-label">To</span>
          <span className="cal-form-pair">
            <input type="date" aria-label="To day" value={draft.to} disabled={busy} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
            {!draft.allDay && <input type="time" aria-label="To time" step={900} value={draft.toTime} disabled={busy} onChange={(e) => setDraft({ ...draft, toTime: e.target.value })} />}
          </span>
        </label>
      </div>
      {repeating && <SegRadios label="Which of its events" options={repeating} value={scope} onPick={setScope} disabled={busy} />}
      {!editing && (
        <div role="radiogroup" aria-labelledby={`${id}-which`} className="cal-form-cals">
          <span id={`${id}-which`} className="field-label">
            Which calendar
          </span>
          {writable.map((c) => (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={c.id === calendar}
              className="cal-form-cal"
              style={calColour(c.colour)}
              tabIndex={c.id === calendar ? 0 : -1}
              disabled={busy}
              onClick={() => setCalendar(c.id)}
              onKeyDown={(e) => radioKeys(e, writable, writable.findIndex((x) => x.id === calendar), (x) => setCalendar(x.id))}
            >
              <span className="cal-dot" aria-hidden="true" />
              <span className="cal-form-cal-name">{c.name}</span>
              <span className="tiny faint">{c.where}</span>
            </button>
          ))}
        </div>
      )}
      {editing && editing.calendar.source.kind !== "desk" && <span className="small faint">{savesTo(editing.calendar)}</span>}
      <Said said={said} />
      <div className="cal-form-foot">
        {editing ? (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void remove()}>
            Delete
          </button>
        ) : (
          <span className="small faint">{savesTo(target)}</span>
        )}
        <button type="submit" className="btn btn-signal" disabled={busy || !title.trim()}>
          Save
        </button>
      </div>
    </form>
  );
}
