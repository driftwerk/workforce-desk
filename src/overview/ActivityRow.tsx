import { memo, useMemo } from "react";
import { EventTicketChip } from "../board/TicketChip";
import { useChat } from "../chat/store";
import { placeLabel } from "../floor/target";
import { clock } from "../floor/time";
import { useSessionNames } from "../groups/names";
import { useDesk } from "../hub/store";
import type { ActivityEvent, Room } from "../hub/types";
import { openTarget } from "../shell/navigate";
import { agentNamer, eventTarget, lineOf, toneOf } from "./activity";

// One event of the crew's activity, as a row: what a ticket's history lists.

/** What Activity's rows name and place things by, read once for a list:
 *  a row reads nothing of its own, so a change elsewhere costs it nothing. */
interface RowWords {
  names: Readonly<Record<string, string>>;
  agentName: (id: string) => string | undefined;
  rooms: Readonly<Record<string, Room>>;
}

export const useRowWords = (): RowWords => {
  const names = useSessionNames();
  const roster = useChat((s) => s.roster);
  const localHub = useChat((s) => s.hubs.find((h) => h.local)?.id);
  const rooms = useDesk((s) => s.rooms);
  const agentName = useMemo(() => agentNamer(roster, localHub), [roster, localHub]);
  return useMemo(() => ({ names, agentName, rooms }), [names, agentName, rooms]);
};

export const ActivityRow = memo(function ActivityRow({ event, words }: { event: ActivityEvent; words: RowWords }) {
  const { rooms } = words;
  const line = lineOf(event, words.names, words.agentName);
  const target = eventTarget(event, rooms);
  const where = event.place ? placeLabel(event.place, rooms) : null;
  const thread = event.place?.kind === "room" && event.place.thread ? " ▸ thread" : "";
  // A row about a room message opens it.
  const Text = target ? "button" : "span";
  return (
    <li className="ev" data-message-id={event.id}>
      <time className="ev-time" dateTime={event.at}>
        {clock(event.at)}
      </time>
      <span className={`ev-dot ev-${toneOf(event)}`} aria-hidden="true" />
      <Text className={target ? "ev-text ev-link" : "ev-text"} {...(target ? { type: "button" as const, onClick: () => openTarget(target) } : {})}>
        {line.lead && (line.lead.session ? <span className="mono ev-who">{line.lead.name}</span> : <b>{line.lead.name}</b>)}{" "}
        {line.parts.map((p, i) =>
          p.name ? (
            p.session ? (
              <span key={i} className="mono">
                {p.text}
              </span>
            ) : (
              <b key={i}>{p.text}</b>
            )
          ) : (
            <span key={i}>{p.text}</span>
          ),
        )}
        {where && (
          <span className="faint">
            {" "}
            {where}
            {thread}
          </span>
        )}
        {event.reason && <span className="ev-reason">{event.reason}</span>}
      </Text>
      {event.ticket && <EventTicketChip id={event.ticket} />}
    </li>
  );
});
