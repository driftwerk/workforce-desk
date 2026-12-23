import { useState } from "react";
import { openUrl } from "../platform";
import { writeToDesk } from "../ui/askDesk";
import { changeable } from "./acting";
import type { Calendar, Occurrence } from "./api";
import { calColour } from "./colour";
import { EventForm } from "./EventForm";
import { draftOf, whenText } from "./layout";
import { Said } from "./run";

/** What an event's details say under it, when it has no notes: where a
 *  change to it goes. */
const changesGo = (calendar: Calendar | undefined): string =>
  !calendar || calendar.source.kind === "desk"
    ? ""
    : calendar.source.kind === "ics"
      ? "Read-only: it comes from a calendar link."
      : calendar.writable
        ? `Changes to it ask you first, then go back to ${calendar.where}.`
        : `To change it, ask Desk: it changes ${calendar.where} with your go-ahead.`;

/** An event's own link, when it is a web page: a calendar link's events
 *  say what they like, so nothing else is opened. */
export const webLink = (link: string | undefined): string | null => {
  if (!link) return null;
  try {
    return ["http:", "https:"].includes(new URL(link).protocol) ? link : null;
  } catch {
    return null;
  }
};

/** What Desk is asked about an event: its title, when it is and its
 *  calendar, in words. */
export const askAbout = (o: Occurrence, calendar: Calendar | undefined, zone: string): string =>
  `About “${o.title}” (${whenText(o.when, zone)}${calendar ? `, on my ${calendar.name} calendar` : ""}): `;

/** An event's details: its title, when, where it is from, its notes; Edit
 *  for one of a calendar you can write to, and Ask Desk. */
export function EventPopover({
  occurrence: o,
  calendar,
  zone,
  onClose,
}: {
  occurrence: Occurrence;
  calendar: Calendar | undefined;
  zone: string;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const canEdit = changeable(o, calendar);
  if (editing && canEdit) return <EventForm zone={zone} writable={[calendar]} draft={draftOf(o.when, zone)} editing={{ occurrence: o, calendar }} onClose={onClose} />;
  const note = o.notes?.trim() || changesGo(calendar);
  const link = webLink(o.link);
  return (
    <div className="cal-pop">
      <b className="cal-pop-title">{o.title}</b>
      <span className="cal-pop-when">{whenText(o.when, zone)}</span>
      <div className="cal-pop-from" style={calColour(calendar?.colour)}>
        <span className="cal-dot" aria-hidden="true" />
        <span>
          From <b>{calendar?.name ?? "a calendar no longer here"}</b>
          {calendar && <> · {calendar.where}</>}
        </span>
      </div>
      {o.also && <span className="small muted">{o.also}</span>}
      {o.location && <span className="small">{o.location}</span>}
      {note && <span className="small faint cal-pop-note">{note}</span>}
      {!!o.attendees?.length && (
        <span className="small muted">
          {o.attendees.length === 1 ? "1 guest" : `${o.attendees.length} guests`}: {o.attendees.map((a) => a.name ?? a.email).join(", ")}
        </span>
      )}
      <Said said={said} />
      <div className="cal-pop-acts">
        {canEdit && (
          <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
        {link && (
          <button type="button" className="btn btn-sm" onClick={() => openUrl(link)}>
            Open it
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm btn-signal"
          onClick={() => {
            if (writeToDesk(askAbout(o, calendar, zone))) onClose();
            else setSaid("Desk’s agent isn’t on this computer to ask.");
          }}
        >
          Ask Desk
        </button>
      </div>
    </div>
  );
}
