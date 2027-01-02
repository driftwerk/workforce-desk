import { useMemo, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { STATE_TITLE } from "../board/board";
import { useBoard } from "../board/store";
import { namesKey } from "../board/TicketChip";
import { lookOf, sessionLine } from "../floor/background";
import { sessionWaits } from "../floor/needs";
import { useNeedCounts } from "../floor/store";
import { useHubLayout } from "../groups/hubLayout";
import { useSessionName } from "../groups/names";
import { heldKey } from "../hub/machines";
import { useDesk } from "../hub/store";
import { useSettings } from "../settings/store";
import { parseSessionLink, sessionLink } from "../shell/hubLinks";
import { openLink, parseTicketLink, ticketLink } from "../shell/links";
import { childWords } from "../ui/childWords";
import { keyedTickets, mentionParts, mentionsOf, namedSessions, sessionsOn, type Known } from "./find";

const NONE_GIVEN: Readonly<Record<string, string>> = {};

let worked: { of: readonly [Parameters<typeof mentionsOf>[0], Parameters<typeof mentionsOf>[1], Readonly<Record<string, string>>]; known: Known } | null = null;

/** What can be mentioned now, worked out once per change to it and shared
 *  by everything that shows an agent's words. */
export const useMentions = (): Known => {
  const tickets = useBoard((s) => keyedTickets(s.tickets));
  const sessions = useDesk((s) => namedSessions(s.sessions));
  const local = useSettings((s) => s.sessionNames);
  const given = useHubLayout((s) => s.layout !== null) ? NONE_GIVEN : local;
  if (worked?.of[0] !== tickets || worked.of[1] !== sessions || worked.of[2] !== given) worked = { of: [tickets, sessions, given], known: mentionsOf(tickets, sessions, given) };
  return worked.known;
};

function MentionAnchor({ href, label, title, className, children }: { href: string; label: string; title: string; className: string; children: ReactNode }) {
  return (
    <a
      className={`mention ${className}`}
      href={href}
      aria-label={label}
      title={title}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        openLink(href);
      }}
    >
      {children}
    </a>
  );
}

/** What session `name` is called beside ticket `ticketKey`, which says the
 *  key already. */
const nameBeside = (name: string, ticketKey: string): string =>
  namesKey(name, ticketKey) ? name.trimStart().slice(ticketKey.length).replace(/^[\s:·–—_-]+/, "") || "session" : name;

/** A session mentioned, with its state, which stays current: the words it
 *  was mentioned by, or its name beside the ticket it is on; `still` where
 *  its state shows already. Gone meanwhile, it is those words alone. */
function SessionMention({ session: key, beside, still = false, children }: { session: string; beside?: string; still?: boolean; children?: ReactNode }) {
  const session = useDesk((s) => s.sessions[key]);
  const name = useSessionName(key, session?.name ?? "");
  if (!session) return <>{children}</>;
  const line = sessionLine(session);
  const said = childWords(children);
  const open = `Open session ${name}, ${line}`;
  return (
    <MentionAnchor className="mention-session" href={sessionLink(key)} label={said && said !== name ? `${said}: ${open}` : open} title={`${name} · ${line}`}>
      {!still && <span className={`dot dot-${lookOf(session)}`} aria-hidden="true" />}
      <span className="mention-name">{beside ? nameBeside(name, beside) : children}</span>
    </MentionAnchor>
  );
}

/** The words that name session `id`, as its link while Desk has it. */
export function SessionNamed({ id, still, children }: { id: string; still?: boolean; children: ReactNode }) {
  const key = useDesk((s) => heldKey(s.sessions, id));
  return key ? (
    <SessionMention session={key} still={still}>
      {children}
    </SessionMention>
  ) : (
    children
  );
}

/** A ticket's sessions, beside it: those that need you while any does,
 *  else all of them. */
function WaitingFirst({ sessions, children }: { sessions: readonly string[]; children: (shown: readonly string[]) => ReactNode }) {
  const needs = useNeedCounts();
  const waiting = useDesk(useShallow((s) => sessions.filter((key) => sessionWaits(key, s.sessions[key], needs))));
  return children(waiting.length ? waiting : sessions);
}

/** A ticket mentioned, as the link that opens it, with links to its
 *  sessions beside it. Gone meanwhile, it is the words alone. */
function TicketMention({ id, children }: { id: string; children: ReactNode }) {
  const t = useBoard((s) => s.tickets[id]);
  const known = useMentions();
  const sessions = useMemo(() => (t ? sessionsOn(t, known) : []), [t, known]);
  if (!t?.key) return <>{children}</>;
  const { key } = t;
  const links = (shown: readonly string[]) => shown.map((s) => <SessionMention key={s} session={s} beside={key} />);
  return (
    <>
      <MentionAnchor className="mention-ticket" href={ticketLink(id)} label={`Open ticket ${key}: ${t.title}, ${STATE_TITLE[t.state]}`} title={`${key} · ${t.title} · ${STATE_TITLE[t.state]}`}>
        {children}
      </MentionAnchor>
      {sessions.length > 0 && (
        <span className="mention-beside" role="group" aria-label={`Sessions on ${key}`}>
          {sessions.length > 1 ? <WaitingFirst sessions={sessions}>{links}</WaitingFirst> : links(sessions)}
        </span>
      )}
    </>
  );
}

/** A link in an agent's markdown to a ticket by its key, or to a session,
 *  as that mention; undefined for any other, drawn as an ordinary link. */
export const mentionLink = (href: string, children: ReactNode): ReactNode => {
  const ticket = parseTicketLink(href);
  if (ticket) return useBoard.getState().tickets[ticket]?.key === childWords(children) ? <TicketMention id={ticket}>{children}</TicketMention> : undefined;
  const session = heldKey(useDesk.getState().sessions, parseSessionLink(href));
  return session ? <SessionMention session={session}>{children}</SessionMention> : undefined;
};

/** Plain words of an agent's, with each ticket and session they mention as
 *  its link. */
export function Mentions({ text }: { text: string }) {
  const known = useMentions();
  const parts = useMemo(() => mentionParts(text, known), [text, known]);
  return parts.map((p, i) => {
    switch (p.kind) {
      case "text":
        return p.text;
      case "ticket":
        return (
          <TicketMention key={i} id={p.id}>
            {p.text}
          </TicketMention>
        );
      case "session":
        return (
          <SessionMention key={i} session={p.key}>
            {p.text}
          </SessionMention>
        );
    }
  });
}
