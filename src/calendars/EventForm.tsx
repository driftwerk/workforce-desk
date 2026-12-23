import { useId, useState } from "react";
import { radioKeys } from "../ui/Dialog";
import type { Calendar, Occurrence } from "./api";
import { calColour } from "./colour";
import { dayName, draftOf, isAllDay, whenOf, type Draft } from "./layout";
import { Said, useRun } from "./run";
import { createEvent, deleteEvent, openAdding, restoreOccurrence, updateEvent } from "./store";

/** What was just done, said in words, and how to take it back where it can be. */
export interface Notice {
  said: string;
  undo: (() => Promise<void>) | null;
}

type Stage = { kind: "form" } | ({ kind: "done" } & Notice);

/** A new event on a Desk calendar, or one being changed: its title, when
 *  it is and (new) which calendar. It saves straight away, and what was
 *  done can be taken back. An event changed meanwhile shows as it is now. */
export function EventForm({
  zone,
  writable,
  draft: first,
  editing,
  onDraft,
  onDeleted,
  onClose,
}: {
  zone: string;
  /** The calendars it can go on. */
  writable: readonly Calendar[];
  draft: Draft;
  editing?: { occurrence: Occurrence; calendar: Calendar };
  onDraft?: (d: Draft) => void;
  /** An event deleted: said where it outlives the form, which goes with it. */
  onDeleted?: (n: Notice) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [title, setTitle] = useState(editing?.occurrence.title ?? "");
  const [draft, setDraftState] = useState(first);
  const [calendar, setCalendar] = useState(editing?.calendar.id ?? writable[0]?.id ?? null);
  const [stage, setStage] = useState<Stage>({ kind: "form" });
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
        <p className="small muted">For now, events are added to Desk calendars. Start one, then add this to it.</p>
        <div className="cal-form-foot">
          <button type="button" className="btn btn-signal" onClick={() => openAdding("new")}>
            New Desk calendar
          </button>
        </div>
      </div>
    );

  if (stage.kind === "done")
    return (
      <div className="cal-form">
        <div className="cal-done" role="status">
          <span>{stage.said}</span>
          {stage.undo && (
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run(stage.undo!)}>
              Undo
            </button>
          )}
        </div>
        <Said said={said} />
      </div>
    );

  const target = editing?.calendar ?? writable.find((c) => c.id === calendar);
  const eventZone = editing && !isAllDay(editing.occurrence.when) ? editing.occurrence.when.zone : undefined;
  const save = () =>
    run(async () => {
      const when = whenOf(draft, zone, eventZone);
      if ("said" in when) return say(when.said);
      if (!target) return say("Pick a calendar for it.");
      const fields = { title: title.trim(), when: when.when };
      if (editing) {
        await updateEvent(editing.occurrence, fields);
        return onClose();
      }
      const made = await createEvent(target.id, fields);
      setStage({
        kind: "done",
        said: `Added to ${target.name}.`,
        undo: async () => {
          await deleteEvent(made);
          setStage({ kind: "form" });
        },
      });
    });
  const remove = () =>
    run(async () => {
      if (!editing) return;
      const { occurrence: o, calendar: c } = editing;
      await deleteEvent(o);
      onDeleted?.({
        said: `Deleted from ${c.name}.`,
        undo:
          o.recurring && o.occurrence
            ? () => restoreOccurrence(o)
            : async () => {
                await createEvent(c.id, { title: o.title, when: o.when, notes: o.notes, location: o.location, busy: o.busy });
              },
      });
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
      <Said said={said} />
      <div className="cal-form-foot">
        {editing ? (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void remove()}>
            Delete
          </button>
        ) : (
          <span className="small faint">A Desk calendar: saves straight away.</span>
        )}
        <button type="submit" className="btn btn-signal" disabled={busy || !title.trim()}>
          Save
        </button>
      </div>
    </form>
  );
}
