import { useState } from "react";
import { bossHandles, lookOf, sessionLine, shownState, waitsOnYou } from "../../../src/floor/background";
import { since } from "../../../src/floor/time";
import { sortedSessions } from "../../../src/hub/sessions";
import type { Session } from "../../../src/hub/types";
import { paired, useComputers } from "../computers";
import { useLive } from "../live";
import type { Computer } from "../native";
import { push } from "../nav";
import { ComputerLine, Empty, IconButton, Mark, Title, TroubleCard } from "../ui";

const FILTERS = {
  all: { label: "All", takes: () => true },
  needs: { label: "Needs you", takes: waitsOnYou },
  working: { label: "Working", takes: (s: Session) => ["working", "starting"].includes(shownState(s)) || bossHandles(s) },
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
  const desks = useLive((s) => s.desks);
  const [filter, setFilter] = useState<Filter>("all");
  const all = computers.flatMap((c) => listed(desks[c.id]?.sessions));
  const count = (f: Filter) => all.filter(FILTERS[f].takes).length;
  return (
    <main className="screen">
      <Title action={<IconButton icon="settings" label="Settings" onPress={() => push({ page: "settings" })} />}>Sessions</Title>
      <div className="chips" role="group" aria-label="Show">
        {NAMES.map((f) => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {FILTERS[f].label}
            {(f === "needs" || f === "working") && count(f) > 0 && ` ${count(f)}`}
          </button>
        ))}
      </div>
      {computers.map((c) => (
        <OnComputer key={c.id} computer={c} sessions={listed(desks[c.id]?.sessions).filter(FILTERS[filter].takes)} />
      ))}
      {computers.some((c) => desks[c.id]?.sessions) && count(filter) === 0 && <Empty title={NONE[filter]} />}
    </main>
  );
}

function OnComputer({ computer, sessions }: { computer: Computer; sessions: Session[] }) {
  return (
    <section className="group">
      <ComputerLine computer={computer} />
      <TroubleCard computer={computer} />
      {sessions.length > 0 && (
        <ul className="card rows">
          {sessions.map((s) => (
            <Row key={s.id} computer={computer.id} session={s} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Row({ computer, session }: { computer: string; session: Session }) {
  return (
    <li>
      <button type="button" className="row" onClick={() => push({ page: "session", computer, id: session.id })}>
        <Mark name={nameOf(session)} engine={session.engine} look={lookOf(session)} />
        <span className="row-words">
          <span className="row-top">
            <b>{nameOf(session)}</b>
            <time>{since(session.updatedAt)}</time>
          </span>
          {session.goal && <span className="muted">{session.goal}</span>}
          <span className="state" data-state={waitsOnYou(session) ? "blocked" : bossHandles(session) ? "idle" : shownState(session)}>
            {sessionLine(session)}
          </span>
        </span>
      </button>
    </li>
  );
}
