import { useState } from "react";
import { bossHandles, lookOf, shownState, waitsOnYou } from "../../../src/floor/background";
import { since } from "../../../src/floor/time";
import { sortedSessions } from "../../../src/hub/sessions";
import type { Session } from "../../../src/hub/types";
import { paired, useComputers } from "../computers";
import { refreshSessions, useLive } from "../live";
import type { Computer } from "../native";
import { push } from "../nav";
import { Pull } from "../Pull";
import { ComputerLine, Empty, IconButton, Mark, NoComputer, Title, TroubleCard } from "../ui";
import { isBusy, lineOf } from "../words";

const FILTERS = {
  all: { label: "All", takes: () => true },
  needs: { label: "Needs you", takes: (s: Session, fresh: boolean) => fresh && waitsOnYou(s) },
  working: { label: "Working", takes: (s: Session, fresh: boolean) => fresh && isBusy(s) },
  done: { label: "Done", takes: (s: Session) => shownState(s) === "done" },
} as const;

type Filter = keyof typeof FILTERS;

const NONE: Record<Filter, string> = {
  all: "No sessions yet",
  needs: "No session needs you",
  working: "Nothing is working now",
  done: "Nothing is done yet",
};

const NAMES = Object.keys(FILTERS) as Filter[];

export const nameOf = (s: Session): string => s.displayName || s.name;

/** The sessions Desk lists: a closed one is gone from there too. */
const listed = (sessions: Record<string, Session> | undefined): Session[] => sortedSessions(sessions ?? {}).filter((s) => s.state !== "closed");

export function Sessions() {
  const computers = paired(useComputers((s) => s.list));
  const { desks, fresh } = useLive();
  const [filter, setFilter] = useState<Filter>("all");
  const isFresh = (c: Computer) => !!fresh[c.id]?.sessions;
  const shown = (c: Computer, f: Filter) => listed(desks[c.id]?.sessions).filter((s) => FILTERS[f].takes(s, isFresh(c)));
  const count = (f: Filter) => computers.reduce((n, c) => n + shown(c, f).length, 0);
  const unknown = (filter === "needs" || filter === "working") && !computers.every(isFresh);
  return (
    <main className="screen">
      <Pull refresh={refreshSessions} />
      <Title action={<IconButton icon="settings" label="Settings" onPress={() => push({ page: "settings" })} />}>Sessions</Title>
      {computers.length === 0 ? (
        <NoComputer title="Your sessions show here" />
      ) : (
        <div className="chips" role="group" aria-label="Show">
          {NAMES.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {FILTERS[f].label}
              {(f === "needs" || f === "working") && count(f) > 0 && ` ${count(f)}`}
            </button>
          ))}
        </div>
      )}
      {computers.map((c) => (
        <OnComputer key={c.id} computer={c} sessions={shown(c, filter)} fresh={isFresh(c)} />
      ))}
      {computers.some((c) => desks[c.id]?.sessions) && count(filter) === 0 && <Empty title={unknown ? "Nothing to show while a computer is away" : NONE[filter]} />}
    </main>
  );
}

function OnComputer({ computer, sessions, fresh }: { computer: Computer; sessions: Session[]; fresh: boolean }) {
  return (
    <section className="group">
      <ComputerLine computer={computer} />
      <TroubleCard computer={computer} />
      {sessions.length > 0 && (
        <ul className="card rows">
          {sessions.map((s) => (
            <Row key={s.id} computer={computer.id} session={s} fresh={fresh} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Row({ computer, session, fresh }: { computer: string; session: Session; fresh: boolean }) {
  return (
    <li>
      <button type="button" className={fresh ? "row" : "row past"} onClick={() => push({ page: "session", computer, id: session.id })}>
        <Mark name={nameOf(session)} engine={session.engine} look={fresh ? lookOf(session) : undefined} />
        <span className="row-words">
          <span className="row-top">
            <b>{nameOf(session)}</b>
            <time>{since(session.updatedAt)}</time>
          </span>
          {session.goal && <span className="muted">{session.goal}</span>}
          <span className="state" data-state={!fresh ? undefined : waitsOnYou(session) ? "blocked" : bossHandles(session) ? "idle" : shownState(session)}>
            {lineOf(session, fresh)}
          </span>
        </span>
      </button>
    </li>
  );
}
