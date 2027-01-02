import { LOCAL, machineOf } from "../hub/machines";
import type { Session, Ticket } from "../hub/types";
import { ticketIndex } from "./store";
import { namesKey } from "./TicketChip";

/** A ticket's key at the start of a name: `ACM-12 Fix the flaky`. */
const KEY = /^\s*([A-Za-z][A-Za-z0-9]*-\d+)(?![A-Za-z0-9])/;

/** What a session's row is about, in its ticket's words: the title, after
 *  the key unless the name says it. The ticket is the one the session works
 *  on, or, for a machine's (whose tickets this computer's board doesn't tie to
 *  it), the one its name begins with. With none, what it was started to do,
 *  by its first line. */
export const ticketOfRow = (tickets: Readonly<Record<string, Ticket>>, name: string, hubName: string, session: Session | null): string | null => {
  const { bySession, byKey } = ticketIndex(tickets);
  const named = (n: string) => byKey.get(KEY.exec(n)?.[1]?.toUpperCase() ?? "");
  const t = (session && machineOf(session) === LOCAL ? bySession.get(session.id) : undefined) ?? named(name) ?? named(hubName);
  if (t) return t.key && !namesKey(name, t.key) ? `${t.key} · ${t.title}` : t.title;
  return session?.goal.trim().split("\n")[0]?.slice(0, 200) || null;
};
