import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useBoard } from "../board/store";
import { openInMain } from "../grids/elsewhere";
import type { DeskHub } from "../hub/client";
import { LOCAL, sessionKey } from "../hub/machines";
import { useDesk, useHubOf } from "../hub/store";
import type { KeptExchange, MemoryHit } from "../hub/types";
import { openMessage, showChat } from "../rooms/openThread";
import { openTarget } from "../shell/navigate";
import { useUi } from "../shell/ui";
import { selectThread } from "../threads/store";
import { useModal } from "../ui/Dialog";
import { listboxKey } from "../ui/listbox";
import { plainError } from "../ui/plainError";
import { NEAR, useEverything, type Row } from "./everything";
import {
  KIND_FILTERS,
  MIN_QUERY,
  hitLine,
  hitText,
  searchNotice,
  sessionOf,
  whenOf,
  type MemoryFilters,
  type MemoryKindFilter,
} from "./search";
import { HIT_KIND, shortFile } from "./words";

/** The groups a search may be narrowed to, as the hub knows them: each of
 *  the person's, and Ungrouped. */
export function useMemoryGroups(hub: DeskHub | null): { id: string; name: string }[] {
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (!hub) return;
    let live = true;
    hub.memorySettings().then(
      (s) => live && setGroups((s?.groups ?? []).map(({ id, name }) => ({ id, name }))),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [hub]);
  return groups;
}

/** The Group and Kind filters: only those the hub's search takes. */
export function SearchFilters({
  groups,
  filters,
  onChange,
}: {
  groups: { id: string; name: string }[];
  filters: MemoryFilters;
  onChange: (f: MemoryFilters) => void;
}) {
  return (
    <span className="memory-filters small">
      <label>
        <span className="faint">Group</span>
        <select className="pc-engine" value={filters.group ?? ""} onChange={(e) => onChange({ ...filters, group: e.target.value || undefined })}>
          <option value="">All</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
          <option value="ungrouped">Ungrouped</option>
        </select>
      </label>
      <label>
        <span className="faint">Kind</span>
        <select
          className="pc-engine"
          value={filters.kind ?? ""}
          onChange={(e) => onChange({ ...filters, kind: (e.target.value || undefined) as MemoryKindFilter | undefined })}
        >
          <option value="">All</option>
          {KIND_FILTERS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
      </label>
    </span>
  );
}

/** One hit, as a list shows it: what it is, where from and when, and what
 *  it says; marked when it's from another group than the one written to. */
export function HitRow({ hit, otherGroup = false, mark }: { hit: MemoryHit; otherGroup?: boolean; mark?: ReactNode }) {
  return (
    <>
      <span className="memory-result-head">
        {mark}
        {otherGroup && <span className="chip chip-group small">{hit.groupName ?? "Ungrouped"} · another group</span>}
        <span className="faint small memory-result-line">
          {hitLine(hit)}
          {hit.superseded && " · replaced"}
        </span>
      </span>
      <span className="memory-result-text">{hitText(hit)}</span>
    </>
  );
}

/** A row of ⌘K's list: what it is, where and when, and what it's called or
 *  says; marked when it is only near to what was typed. */
function FoundRow({ row }: { row: Row }) {
  const related = row.near === NEAR.related && <span className="chip small">Related</span>;
  if (row.kind === "memory") return <HitRow hit={row.hit} mark={related} />;
  return (
    <>
      <span className="memory-result-head">
        {related}
        <span className="faint small memory-result-line">{row.line}</span>
      </span>
      <span className="memory-result-text">{row.text}</span>
    </>
  );
}

/** Takes the person to what `row` is, `q` searched for in it. */
const openRow = (row: Exclude<Row, { kind: "memory" }>, q: string): void => {
  useUi.getState().closeSettings();
  switch (row.kind) {
    case "session":
      if (row.away) return useDesk.getState().fail(`${row.text} is on ${row.away}, which Desk isn’t connected to right now.`);
      return openTarget({ kind: "session", sessionId: row.session });
    case "ticket": {
      const board = useBoard.getState();
      if (!board.tickets[row.id]) void board.fetched(row.id).catch(useDesk.getState().fail);
      return openInMain({ kind: "ticket", id: row.id });
    }
    case "message":
      return openMessage(row.agent, row.id);
    case "thread": {
      const { target, matches, name } = row.thread;
      if (target.kind === "dm") return openMessage(`${target.hub}/${target.agent}`, matches[0]!.id);
      if (target.ref.kind !== "dm") return openTarget({ kind: "thread", ref: target.ref });
      showChat(`${target.ref.hub}/${target.ref.agent}`);
      return selectThread(target.ref, { q, at: matches[0]!.id }, name);
    }
  }
};

/** ⌘K: searches everything Desk keeps as you type, in one list, what's
 *  called by the words typed first: tickets, sessions, Desk's conversation
 *  and threads, and what Desk remembers, narrowed by group or kind. Memory's
 *  hits open to read, and from there their session; the rest open. */
export function SearchMemory({ onClose }: { onClose: () => void }) {
  const hub = useHubOf(LOCAL);
  const groups = useMemoryGroups(hub);
  const [q, setQ] = useState("");
  const [filters, setFilters] = useState<MemoryFilters>({});
  const [reading, setReading] = useState<MemoryHit | null>(null);
  const { ran, rows, waiting, failed, memory, more } = useEverything(hub, q, filters);
  // The row chosen is kept by what it is, not by its place: answers still
  // arriving above it never change what Enter opens.
  const [chosen, setChosen] = useState<string | null>(null);
  const at = rows.findIndex((r) => r.key === chosen);
  const active = Math.max(0, at);
  const firstKey = rows[0]?.key;
  const ref = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const listId = useId();
  const count = rows.length;
  const optionId = (i: number) => `${listId}-${i}`;
  const choose = (i: number) => {
    const row = rows[i]!;
    if (row.kind === "memory") return setReading(row.hit);
    openRow(row, ran ?? "");
    onClose();
  };
  const onKeyDown = useModal(ref, () => (reading ? back() : onClose()));
  useEffect(() => setChosen(null), [ran, filters]);
  useEffect(() => {
    if (at < 0 && firstKey) setChosen(firstKey);
  }, [at, firstKey]);
  const back = () => {
    setReading(null);
    requestAnimationFrame(() => field.current?.focus());
  };
  const notice = searchNotice(memory);
  const short = q.trim().length < MIN_QUERY;
  const busy = waiting.length > 0;
  const searched = ran !== null && !busy;

  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()} onKeyDown={onKeyDown}>
      <div ref={ref} className="quick-ask memory-palette" role="dialog" aria-modal="true" aria-label="Search Desk" tabIndex={-1}>
        {reading ? (
          <ReadHit hit={reading} hub={hub} onBack={back} onOpened={onClose} />
        ) : (
          <>
            <input
              ref={field}
              data-autofocus
              value={q}
              placeholder="Search tickets, sessions, conversations and memory"
              aria-label="Search Desk"
              role="combobox"
              aria-expanded={count > 0}
              aria-controls={listId}
              aria-activedescendant={active < count ? optionId(active) : undefined}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") return;
                const move = (i: number) => {
                  setChosen(rows[i]!.key);
                  document.getElementById(optionId(i))?.scrollIntoView({ block: "nearest" });
                };
                listboxKey(e, count, active, { move, choose, close: onClose }, { typing: true });
              }}
            />
            <SearchFilters groups={groups} filters={filters} onChange={setFilters} />
            {filters.group && (!filters.kind || filters.kind === "exchanges") && <p className="small faint">Tickets and Desk’s conversations aren’t in a group, so they’re left out.</p>}
            {notice && (
              <p className="small faint" role="status">
                {notice}
              </p>
            )}
            {failed.map((f) => (
              <p key={f.place} className="small state-blocked" role="alert">
                {f.place} couldn’t be searched: {f.why}
              </p>
            ))}
            {short ? (
              <p className="small faint">Tickets and sessions by name, what you and Desk said, and what sessions said and decided.</p>
            ) : searched && count === 0 ? (
              <p className="small faint">{failed.length ? "Nothing found in the rest." : "Nothing found."}</p>
            ) : searched && rows[0]!.near === NEAR.related ? (
              <p className="small faint">Nothing has all of those words. These are related.</p>
            ) : (
              busy && count === 0 && <p className="small faint">Searching…</p>
            )}
            {count > 0 && (
              <ul className="memory-results" role="listbox" id={listId} aria-label="Results">
                {rows.map((r, i) => (
                  <li key={r.key} id={optionId(i)} role="option" aria-selected={i === active} className="memory-result" onMouseMove={() => setChosen(r.key)} onClick={() => choose(i)}>
                    <FoundRow row={r} />
                  </li>
                ))}
              </ul>
            )}
            {count > 0 && busy && <p className="small faint">Still searching: {waiting.join(", ")}.</p>}
            {searched && more.length > 0 && <p className="small faint">There may be more {new Intl.ListFormat("en").format(more)} than these. Add a word to narrow it.</p>}
          </>
        )}
      </div>
    </div>
  );
}

/** A hit read in full: the whole exchange where Desk still lists it, the
 *  note as found otherwise, and its session to go to. */
function ReadHit({ hit, hub, onBack, onOpened }: { hit: MemoryHit; hub: DeskHub | null; onBack: () => void; onOpened: () => void }) {
  const [exchange, setExchange] = useState<KeptExchange | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const key = sessionKey({ id: hit.session });
  const here = useDesk((s) => !!s.sessions[key]);
  const conversation = hit.kind === "exchange" || hit.kind === "compaction";
  useEffect(() => {
    if (!hub || !conversation) return;
    let live = true;
    hub.sessionMemory(hit.session).then(
      (m) => live && setExchange(m?.exchanges.find((x) => x.at === hit.at) ?? null),
      (e: unknown) => live && setProblem(plainError(e)),
    );
    return () => {
      live = false;
    };
  }, [hub, hit, conversation]);
  const ask = exchange?.ask ?? hit.ask;
  const answer = exchange?.answer ?? hit.answer;
  return (
    <article className="memory-read" aria-label={`${HIT_KIND[hit.kind]} from ${sessionOf(hit)}`}>
      <header className="memory-read-head">
        <button type="button" className="link small" autoFocus onClick={onBack}>
          ← Back to results
        </button>
      </header>
      <p className="small faint">
        {[HIT_KIND[hit.kind], sessionOf(hit), hit.groupName, whenOf(hit.at)].filter(Boolean).join(" · ")}
        {hit.notedByDesk && !hit.confirmed && " · noted by Desk, may be wrong"}
        {hit.confirmed && " · confirmed"}
        {hit.superseded && " · replaced by a later one"}
      </p>
      {conversation ? (
        <dl className="memory-read-body">
          {ask && (
            <>
              <dt className="field-label">Asked</dt>
              <dd className="selectable">{ask}</dd>
            </>
          )}
          <dt className="field-label">{hit.compaction ? "Summary" : "Answered"}</dt>
          <dd className="selectable">{answer}</dd>
          {exchange && exchange.files.length > 0 && (
            <>
              <dt className="field-label">Files</dt>
              <dd className="small mono">{exchange.files.map(shortFile).join(", ")}</dd>
            </>
          )}
        </dl>
      ) : (
        <p className="selectable memory-read-body">{hit.answer}</p>
      )}
      {problem && <p className="small faint">{problem}</p>}
      <footer className="memory-read-foot">
        {here ? (
          <button
            type="button"
            className="btn btn-signal btn-sm"
            onClick={() => {
              openTarget({ kind: "session", sessionId: key });
              onOpened();
            }}
          >
            Open {hit.name ?? "its session"}
          </button>
        ) : (
          <span className="small faint">Desk no longer has this session; this is what it kept.</span>
        )}
      </footer>
    </article>
  );
}
