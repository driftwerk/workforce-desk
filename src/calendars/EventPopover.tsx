import { useState } from "react";
import { openUrl } from "../platform";
import { writeToDesk } from "../ui/askDesk";
import { changeable } from "./acting";
import type { Calendar, Occurrence } from "./api";
import { calColour } from "./colour";
import { EventForm } from "./EventForm";
import { draftOf, whenText } from "./layout";
import { meetingOf } from "./meeting";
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

/** Where a calendar is, without the words its name already says, as for
 *  a calendar named after the account it is in. */
export const whereBeside = (calendar: Calendar): string =>
  calendar.where
    .split(" · ")
    .filter((part) => part !== calendar.name)
    .join(" · ");

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** An event's details: its title, when, the calendars it is on, the call
 *  it invites you to, its notes and guests; Edit for one of a calendar you
 *  can write to, and Ask Desk. */
export function EventPopover({
  occurrence: o,
  calendars,
  zone,
  onClose,
}: {
  occurrence: Occurrence;
  calendars: ReadonlyMap<string, Calendar>;
  zone: string;
  onClose: () => void;
}) {
  const calendar = calendars.get(o.calendar);
  const [editing, setEditing] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const canEdit = changeable(o, calendar);
  if (editing && canEdit) return <EventForm zone={zone} writable={[calendar]} draft={draftOf(o.when, zone)} editing={{ occurrence: o, calendar }} onClose={onClose} />;
  const meeting = meetingOf(o);
  const join = meeting.join;
  const note = meeting.notes || changesGo(calendar);
  const link = webLink(o.link);
  const sources = [o.calendar, ...(o.elsewhere ?? [])].map((id) => ({ id, calendar: calendars.get(id) }));
  const guests = o.attendees ?? [];
  return (
    <div className="cal-pop">
      <b className="cal-pop-title">{o.title}</b>
      <span className="cal-pop-when">{whenText(o.when, zone)}</span>
      <div className="cal-pop-body">
        <ul className="cal-pop-from" aria-label={sources.length === 1 ? "Calendar" : "Calendars"}>
          {sources.map(({ id, calendar: c }) => (
            <li key={id} style={calColour(c?.colour)}>
              <span className="cal-dot" aria-hidden="true" />
              <b>{c?.name ?? "A calendar no longer here"}</b>
              {c && whereBeside(c) && <span className="faint">{whereBeside(c)}</span>}
            </li>
          ))}
        </ul>
        {!o.elsewhere?.length && o.also && <span className="small muted">{o.also}</span>}
        {o.location && o.location !== join?.url && <span className="small">{o.location}</span>}
        {note && <p className="small faint cal-pop-note">{note}</p>}
        {meeting.dialIn.length > 0 && (
          <details className="cal-pop-fold">
            <summary className="small">Dial in</summary>
            <ul className="small muted">
              {meeting.dialIn.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
        )}
        {guests.length > 0 && (
          <details className="cal-pop-fold">
            <summary className="small">{plural(guests.length, "guest", "guests")}</summary>
            <ul className="small muted">
              {guests.map((a) => (
                <li key={a.email}>{a.name ?? a.email}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <Said said={said} />
      <div className="cal-pop-acts">
        {join && (
          <button type="button" className="btn btn-sm cal-pop-join" aria-label={`Join on ${join.on}`} onClick={() => openUrl(join.url)}>
            Join
          </button>
        )}
        {canEdit && (
          <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
        {link && link !== join?.url && (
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
