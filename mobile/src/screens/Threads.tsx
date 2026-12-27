import { useEffect, useMemo } from "react";
import { dayClock, dayName, useMinute } from "../../../src/floor/time";
import { anyOf, findTerms, foundName, foundOf, MATCH_WORDS, summaryOf, type FindFilters, type FoundMatch, type FoundThread } from "../../../src/threads/found";
import { clockOf, filterRows, groupByDay, MARK_TONES, MARK_WORDS, tabCounts, type Mark, type Tab, type ThreadRow, type Where } from "../../../src/threads/list";
import { excerptParts } from "../../../src/ui/marks";
import { Marked } from "../../../src/ui/Marked";
import { choose } from "../chat";
import { clearFind, featuresSignature, findMore, runFind, setFindFilters, setFindText, useFind, useUnsearchable } from "../find";
import { Icon } from "../icons";
import { keyOf } from "../keys";
import { useLive } from "../live";
import { push, show } from "../nav";
import { Pull } from "../Pull";
import { readOlder, refreshThreads, setFilters, useListing, useReadingThreads, useThreads } from "../threads";
import { Button, Empty, Title } from "../ui";

/** How long typing settles before the places are asked. */
const SETTLE_MS = 250;

const TABS: readonly { tab: Tab; label: string }[] = [
  { tab: "all", label: "All" },
  { tab: "needs", label: "Needs you" },
  { tab: "running", label: "Running" },
  { tab: "mine", label: "Mine" },
  { tab: "finished", label: "Finished" },
];

const WHERE: readonly { where: Where; label: string }[] = [
  { where: "all", label: "Everywhere" },
  { where: "main", label: "Main" },
  { where: "dm", label: "Other agents" },
  { where: "slack", label: "Slack" },
  { where: "retired", label: "Old channels" },
];

const FROM: readonly { from: FindFilters["from"]; label: string }[] = [
  { from: "anyone", label: "From anyone" },
  { from: "you", label: "From you" },
  { from: "agent", label: "From agents" },
];

const WHEN: readonly { when: FindFilters["when"]; label: string }[] = [
  { when: "any", label: "Any time" },
  { when: "day", label: "Today" },
  { when: "week", label: "Past week" },
  { when: "month", label: "Past month" },
];

const NONE: Readonly<Record<Tab, string>> = {
  all: "No threads here",
  needs: "No thread needs you",
  running: "Nothing is running",
  mine: "No thread on a message of yours",
  finished: "No thread is finished",
};

/** "Mac and Old Works", or how many. */
const places = (names: readonly string[]): string => (names.length > 2 ? `${names.length} places` : names.join(" and "));

export const MarkTag = ({ mark }: { mark: Mark | null }) =>
  mark && (
    <span className="tag" data-tone={MARK_TONES[mark]}>
      {MARK_WORDS[mark]}
    </span>
  );

/** The page of the thread on message `parent` of the DM with `agent` of
 *  `place`, at a search's match when one opened it. */
const openThread = (place: string, agent: string, parent: string, find?: { q: string; at: string }): void =>
  push({ page: "thread", computer: place, agent, parent, ...(find ? { find } : {}) });

export function Threads() {
  const q = useFind((s) => s.text).trim();
  useReadingThreads();
  return (
    <main className="screen">
      <Pull refresh={refreshThreads} />
      <Title>Threads</Title>
      <FindField />
      {q ? <Results q={q} /> : <List />}
    </main>
  );
}

function FindField() {
  const text = useFind((s) => s.text);
  return (
    <label className="find">
      <Icon name="search" size={18} />
      <input type="search" value={text} placeholder="Search threads and replies" aria-label="Search threads and replies" enterKeyHint="search" onChange={(e) => setFindText(e.target.value)} />
    </label>
  );
}

function List() {
  const listing = useListing();
  const filters = useThreads((s) => s.filters);
  const now = useMinute();
  const counts = useMemo(() => tabCounts(listing.rows), [listing.rows]);
  const shown = useMemo(() => filterRows(listing.shown, filters), [listing.shown, filters]);
  const groups = useMemo(() => groupByDay(shown, now), [shown, now]);
  const plus = listing.complete ? "" : "+";
  return (
    <>
      <div className="chips" role="group" aria-label="Show">
        {TABS.map(({ tab, label }) => (
          <button key={tab} type="button" aria-pressed={filters.tab === tab} onClick={() => setFilters({ tab })}>
            {label}
            {counts[tab] > 0 && <span className="how-many"> {`${counts[tab]}${plus}`}</span>}
          </button>
        ))}
      </div>
      <div className="chips" role="group" aria-label="Narrow">
        <button type="button" aria-pressed={filters.unreadOnly} onClick={() => setFilters({ unreadOnly: !filters.unreadOnly })}>
          Unread only
        </button>
        <label className="pick">
          <select aria-label="Where" value={filters.where} onChange={(e) => setFilters({ where: e.target.value as Where })}>
            {WHERE.map(({ where, label }) => (
              <option key={where} value={where}>
                {label}
              </option>
            ))}
          </select>
          <Icon name="down" size={16} />
        </label>
      </div>
      {listing.unreachable.length > 0 && (
        <p className="strip" role="status">
          {places(listing.unreachable)} can’t be reached just now: {listing.unreachable.length === 1 ? "its" : "their"} threads aren’t shown.
        </p>
      )}
      {listing.older.length > 0 && (
        <p className="strip" role="status">
          {places(listing.older)} {listing.older.length === 1 ? "is" : "are"} too old to list threads. Update Desk there to see them.
        </p>
      )}
      {groups.map((g) => (
        <section key={g.label} className="group">
          <h2 className="heading">{g.label}</h2>
          <ul className="card rows">
            {g.rows.map((row) => (
              <Row key={row.key} row={row} />
            ))}
          </ul>
        </section>
      ))}
      {!listing.complete && <Button onPress={readOlder}>Older threads</Button>}
      {!groups.length && listing.complete && !listing.loading && (
        <Empty title={listing.rows.length ? NONE[filters.tab] : "No threads yet"}>{listing.rows.length ? null : "Longer work Desk does for you shows up here."}</Empty>
      )}
      {!groups.length && listing.loading && <Empty title="Getting your threads…" />}
    </>
  );
}

function Row({ row }: { row: ThreadRow }) {
  if (row.ref.kind !== "dm") return null;
  const { hub, agent, parent } = row.ref;
  const unread = row.unread > 0;
  return (
    <li>
      <button type="button" className="row thread-row" data-unread={unread || undefined} onClick={() => openThread(hub, agent, parent)}>
        <span className="row-words">
          <span className="row-top">
            {unread && <span className="dot" aria-label="Unread" />}
            <b>{row.name}</b>
            <MarkTag mark={row.mark} />
            <time>{clockOf(row.lastAt)}</time>
          </span>
          <span className="muted thread-said">
            <span className="thread-where">{row.where}</span> · <span className="who">{row.who}</span> {row.snippet}
          </span>
        </span>
      </button>
    </li>
  );
}

/** Searches again once what's typed or filtered settles, or a place comes
 *  or goes. */
const useFindFeed = (q: string, filters: FindFilters): void => {
  const known = useLive((s) => featuresSignature(s.fresh));
  useEffect(() => {
    const t = setTimeout(() => runFind({ q, filters, open: null, now: Date.now() }), SETTLE_MS);
    return () => clearTimeout(t);
  }, [q, filters, known]);
};

function Results({ q }: { q: string }) {
  const filters = useFind((s) => s.filters);
  const sources = useFind((s) => s.sources);
  const older = useFind((s) => s.older);
  const unsearchable = useUnsearchable();
  const ran = useFind((s) => s.ran);
  const listing = useListing();
  useFindFeed(q, filters);
  const byKey = useMemo(() => new Map(listing.rows.map((r) => [r.key, r])), [listing.rows]);
  const found = useMemo(() => foundOf(sources, byKey, filters), [sources, byKey, filters]);
  const terms = useMemo(() => findTerms(q), [q]);
  const now = useMinute();
  const asked = ran === q;
  return (
    <>
      <div className="chips" role="group" aria-label="Search">
        {FROM.map(({ from, label }) => (
          <button key={from} type="button" aria-pressed={filters.from === from} onClick={() => setFindFilters({ from })}>
            {label}
          </button>
        ))}
      </div>
      <div className="chips" role="group" aria-label="When">
        {WHEN.map(({ when, label }) => (
          <button key={when} type="button" aria-pressed={filters.when === when} onClick={() => setFindFilters({ when })}>
            {label}
          </button>
        ))}
        <button type="button" aria-pressed={filters.finished} onClick={() => setFindFilters({ finished: !filters.finished })}>
          Finished too
        </button>
      </div>
      {found.failed.length > 0 && (
        <p className="strip" role="status">
          {places(found.failed)} didn’t answer: {found.failed.length === 1 ? "its" : "their"} threads aren’t searched.
        </p>
      )}
      {found.stopped.length > 0 && (
        <p className="strip" role="status">
          {places(found.stopped)} stopped answering: what’s here may not be all.
        </p>
      )}
      {older.length > 0 && (
        <p className="strip" role="status">
          {places(older)} can only search each chat’s own messages, not the replies in threads.
        </p>
      )}
      {unsearchable.length > 0 && (
        <p className="strip" role="status">
          {places(unsearchable)} {unsearchable.length === 1 ? "is" : "are"} too old to search. Update Desk there to search {unsearchable.length === 1 ? "its" : "their"} threads.
        </p>
      )}
      {asked && found.threads.length > 0 && <p className="muted find-summary">{summaryOf(found.threads, found.more)}</p>}
      {found.threads.map((t) => (
        <FoundCard key={t.key} found={t} q={q} terms={terms} now={now} />
      ))}
      {found.next && (
        <Button busy={found.paging} onPress={findMore}>
          More results
        </Button>
      )}
      {asked && !found.loading && found.answered && found.threads.length === 0 && (
        <Empty title="No matches in your threads">{anyOf(q) ? "None of those words is in a thread." : filters.finished ? "Try fewer words." : "Try fewer words, or turn on Finished too."}</Empty>
      )}
      {(!asked || (found.loading && found.threads.length === 0)) && <Empty title="Searching…" />}
      <Button onPress={clearFind}>Clear the search</Button>
    </>
  );
}

function FoundCard({ found: t, q, terms, now }: { found: FoundThread; q: string; terms: readonly string[]; now: number }) {
  const open = (m: FoundMatch): void => {
    if (t.target.kind === "dm") {
      choose(keyOf(t.target.hub, t.target.agent));
      show("chat");
      return;
    }
    if (t.target.ref.kind !== "dm") return;
    const { hub, agent, parent } = t.target.ref;
    openThread(hub, agent, parent, { q, at: m.id });
  };
  return (
    <section className="card found" aria-label={foundName(t)}>
      <div className="found-head">
        <b>{foundName(t)}</b>
        <MarkTag mark={t.mark} />
      </div>
      <p className="muted thread-where">
        {t.where} · {dayName(t.at, now)}
        {t.target.kind === "dm" && " · opens the chat"}
      </p>
      <ul className="found-matches">
        {t.matches.map((m) => (
          <li key={m.id}>
            <button type="button" className="found-match" onClick={() => open(m)}>
              <span className="muted">
                {m.who} · {dayClock(m.at, now)} · {MATCH_WORDS[m.kind]}
              </span>
              <span className="found-text">
                <Marked parts={excerptParts(m.excerpt, terms)} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
