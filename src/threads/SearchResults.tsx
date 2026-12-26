import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useChat } from "../chat/store";
import { dayClock, dayName, useMinute } from "../floor/time";
import { useDesk } from "../hub/store";
import { usePaneChanges, useSearchMarks } from "../rooms/DmSearch";
import { snippetParts } from "../rooms/SearchPanel";
import { MARK_TONES, MARK_WORDS, refKey, type ThreadRow } from "./list";
import { agentKey } from "../chat/types";
import { agentOf, anyOf, clearFind, FOUND_DEADLINE_MS, findMore, findTerms, foundOf, runFind, setFindFilters, setFindText, summaryOf, useThreadFind, withDeadline, type FindFilters, type FoundMatch, type FoundThread } from "./search";
import { selectThread, setThreadFind, stageWanted, useThreads, type ThreadFind } from "./store";

// The Threads view's search (DW-1231): the field atop the list, the results
// grouped by thread in the list's place, and the search inside the thread
// open, "2 of 4 ↑ ↓", that a match opens at.

/** How long typing settles before the hubs are asked. */
const SETTLE_MS = 250;

/** The search field atop the list. Escape clears it. */
export function ThreadSearchField() {
  const text = useThreadFind((s) => s.text);
  return (
    <label className="threads-search">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="M20 20l-4-4" />
      </svg>
      <input
        type="search"
        value={text}
        placeholder="Search threads and replies"
        aria-label="Search threads and replies"
        onChange={(e) => setFindText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && text) {
            e.preventDefault();
            e.stopPropagation();
            clearFind();
          }
        }}
      />
    </label>
  );
}

/** Searches again once what's typed or filtered settles. */
export function useFindFeed(): string {
  const text = useThreadFind((s) => s.text);
  const filters = useThreadFind((s) => s.filters);
  const open = useThreads((s) => s.selected);
  const within = filters.within === "open" ? open : null;
  const agents = useChat(
    (s) => `${s.roster.map(agentKey).join(" ")}|${Object.keys(s.rosterErrors).join(" ")}|${s.hubs.map((h) => `${h.id}:${[...(s.hubFeatures[h.id] ?? [])].sort().join(",")}`).join(" ")}`,
  );
  const local = useDesk((s) => !!s.hub);
  const q = text.trim();
  const openKey = within ? refKey(within) : "";
  useEffect(() => {
    if (!q) return;
    const t = setTimeout(() => runFind({ q, filters, open: within, now: Date.now() }), SETTLE_MS);
    return () => clearTimeout(t);
    // `within` is read through `openKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, filters, openKey, agents, local]);
  return q;
}

/** `text` with each run of `terms` marked as one, so a phrase reads whole. */
const phrases = (text: string, terms: string[]): ReactNode[] => {
  if (!terms.length) return [text];
  const one = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.split(new RegExp(`((?:${one})(?:\\s+(?:${one}))*)`, "gi")).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
};

/** A match's words, its own marks where its hub marked them, else the
 *  words searched for. */
const excerptOf = (m: FoundMatch, terms: string[]): ReactNode[] =>
  m.excerpt.includes("\uE000") ? snippetParts(m.excerpt).map((p, i) => (p.match ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>)) : phrases(m.excerpt, terms);

/** "today", "yesterday", else "Tue 3 Dec". */
const dayOf = (iso: string, now: number): string => {
  const day = dayName(iso, now);
  return day === "Today" || day === "Yesterday" ? day.toLowerCase() : day;
};

const KIND_WORDS: Readonly<Record<FoundMatch["kind"], string>> = {
  anchor: "message",
  reply: "reply",
  message: "message",
};

/** Counts each match opened, so only the latest one clicked opens. */
let opening = 0;

/** Opens match `m` of thread `t`: its thread beside the list, searched
 *  inside for `q` and shown at `m`, a room thread's replies read around `m`
 *  first, unless another match or thread was opened meanwhile; an older
 *  hub's DM in main, around it. */
export const openMatch = async (t: FoundThread, m: FoundMatch, q: string): Promise<void> => {
  const asked = ++opening;
  if (t.target.kind === "thread") {
    const ref = t.target.ref;
    const was = useThreads.getState().selected;
    if (ref.kind === "room") await withDeadline(useDesk.getState().page(ref.room, ref.thread, { around: m.id }), FOUND_DEADLINE_MS).catch(() => undefined);
    if (asked === opening && useThreads.getState().selected === was) selectThread(ref, { q, at: m.id }, t.name);
    return;
  }
  const key = agentOf(t.target.hub, t.target.agent);
  stageWanted();
  void useDesk.getState().openRoom(null);
  const chat = useChat.getState();
  chat.openDm(key);
  void chat.showAround(key, m.id).catch(() => undefined);
};

const IN: readonly { value: FindFilters["within"]; label: string }[] = [
  { value: "all", label: "In: every thread" },
  { value: "open", label: "In: this thread" },
];
const FROM: readonly { value: FindFilters["from"]; label: string }[] = [
  { value: "anyone", label: "From: anyone" },
  { value: "you", label: "From: you" },
  { value: "agent", label: "From: agents" },
];
const WHEN: readonly { value: FindFilters["when"]; label: string }[] = [
  { value: "any", label: "When: any time" },
  { value: "day", label: "When: today" },
  { value: "week", label: "When: past week" },
  { value: "month", label: "When: past month" },
];

function FindPick<T extends string>({
  label,
  value,
  options,
  onPick,
  disabled,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onPick: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <span className="threads-select">
      <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onPick(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  );
}

const FoundGroup = ({ t, terms, q, now, on }: { t: FoundThread; terms: string[]; q: string; now: number; on: string | null }) => (
  <div className="found-thread" role="group" aria-label={t.name}>
    <h3 className="found-head">
      <span className="found-name">{t.name}</span>
      {t.mark && <span className={`status-chip status-chip-sm tone-${MARK_TONES[t.mark]} thread-mark`}>{MARK_WORDS[t.mark]}</span>}
      <span className="found-where faint small">
        {t.where} · {dayOf(t.at, now)}
      </span>
    </h3>
    {t.matches.map((m) => (
      <button
        key={m.id}
        type="button"
        className={`found-match${on === `${t.key}@${m.id}` ? " on" : ""}`}
        aria-current={on === `${t.key}@${m.id}` ? "true" : undefined}
        onClick={() => void openMatch(t, m, q)}
      >
        <span className="found-meta faint small">
          {m.who} · {dayClock(m.at, now)} · {KIND_WORDS[m.kind]}
        </span>
        <span className="found-text">{excerptOf(m, terms)}</span>
      </button>
    ))}
  </div>
);

/** The results in the list's place: the filters, what was found, grouped by
 *  thread, best match first, and the hubs it couldn't search fully. */
export function FoundList({ q, rows }: { q: string; rows: readonly ThreadRow[] }) {
  const filters = useThreadFind((s) => s.filters);
  const sources = useThreadFind((s) => s.sources);
  const older = useThreadFind((s) => s.older);
  const ran = useThreadFind((s) => s.ran);
  const open = useThreads((s) => s.selected);
  const find = useThreads((s) => s.find);
  const now = useMinute();
  const byKey = useMemo(() => new Map(rows.map((r) => [r.key, r])), [rows]);
  const found = useMemo(() => foundOf(sources, byKey, filters), [sources, byKey, filters]);
  const terms = useMemo(() => findTerms(q), [q]);
  const on = open && find?.at ? `${refKey(open)}@${find.at}` : null;
  const searched = ran === q;
  useEffect(() => {
    if (!open && filters.within === "open") setFindFilters({ within: "all" });
  }, [open, filters.within]);
  return (
    <>
      <div className="threads-filters found-filters">
        <FindPick label="In" value={filters.within} options={IN} disabled={!open} onPick={(within) => setFindFilters({ within })} />
        <FindPick label="From" value={filters.from} options={FROM} onPick={(from) => setFindFilters({ from })} />
        <FindPick label="When" value={filters.when} options={WHEN} onPick={(when) => setFindFilters({ when })} />
        <button type="button" className="threads-toggle" aria-pressed={filters.finished} onClick={() => setFindFilters({ finished: !filters.finished })}>
          {filters.finished ? "✓ " : ""}Finished too
        </button>
      </div>
      <p className="found-summary faint small" aria-live="polite">
        {!searched || (found.loading && !found.threads.length) ? "Searching…" : found.threads.length ? summaryOf(found.threads, found.more) : null}
      </p>
      {searched && older.length > 0 && (
        <p className="found-older faint small" role="status">
          {filters.within === "open"
            ? `${older.join(", ")} can’t search inside threads yet: search this one with the search button in its header.`
            : `${older.join(", ")} can’t search inside threads yet, so only ${older.length === 1 ? "its" : "their"} DMs are searched.`}
        </p>
      )}
      {searched && found.failed.length > 0 && (
        <p className="threads-note small" role="status">
          Left out, as they didn’t answer: {found.failed.join(", ")}.
        </p>
      )}
      {searched && found.stopped.length > 0 && (
        <p className="threads-note small" role="status">
          Stopped answering, so no more can be read from: {found.stopped.join(", ")}.
        </p>
      )}
      <div className="threads-scroll found-scroll">
        {searched && found.answered && !found.loading && !found.failed.length && !found.stopped.length && !found.threads.length ? (
          <p className="threads-empty">No threads match “{q}”. Search what Desk remembers with ⌘K.</p>
        ) : searched ? (
          found.threads.map((t) => <FoundGroup key={t.key} t={t} terms={terms} q={q} now={now} on={on} />)
        ) : null}
        {searched && found.next && (
          <button type="button" className="link small found-more" disabled={found.paging} onClick={findMore}>
            {found.paging ? "Loading…" : "More results"}
          </button>
        )}
      </div>
    </>
  );
}

const FIND_MARKS = { all: "thread-find", current: "thread-find-current" };

/** The messages of `pane` that hold every word of `terms` (any, with
 *  `any`), and message `keep` (a match its hub found as words aren't
 *  matched here), in the order shown. */
const rowsWith = (pane: HTMLElement, terms: readonly string[], any: boolean, keep: string | null): string[] =>
  terms.length
    ? [...pane.querySelectorAll<HTMLElement>("[data-message-id]")].flatMap((row) => {
        const id = row.dataset.messageId;
        const said = (row.querySelector(".msg-body") ?? row).textContent?.toLowerCase() ?? "";
        const holds = (t: string) => said.includes(t);
        return id && (id === keep || (any ? terms.some(holds) : terms.every(holds))) ? [id] : [];
      })
    : [];

/** Brings message `id` of `pane` into view, marked as the match shown. */
const showRow = (pane: HTMLElement, id: string): boolean => {
  const row = pane.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
  if (!row) return false;
  for (const was of pane.querySelectorAll("[data-found]")) was.removeAttribute("data-found");
  row.setAttribute("data-found", "");
  row.scrollIntoView?.({ block: "center" });
  return true;
};

/** What the search inside a thread says of its matches: `found` of them,
 *  the `place`th shown, `plus` while more of the thread is to be read. */
const countOf = ({ missing, failed, terms, found, place, plus }: { missing: boolean; failed: boolean; terms: number; found: number; place: number; plus: string }): string => {
  if (missing) return "No longer here";
  if (failed) return "Couldn’t read it all";
  if (!terms) return "";
  if (!found) return plus ? "Looking…" : "No matches";
  return place < 0 ? `${found}${plus} match${found === 1 && !plus ? "" : "es"}` : `${place + 1} of ${found}${plus}`;
};

/** What of the thread open is yet to be read: some is being read, more
 *  can be (by `read`), all of it is, or the rest couldn't be read. */
export interface Unloaded {
  state: "reading" | "more" | "done" | "failed";
  read: () => void;
}

/** The search inside the thread open: its words, "2 of 4", and ↑ ↓ through
 *  the messages that hold them, the rest of the thread read by `unread`
 *  while it has words. A match a search opened at is shown first, or said
 *  to be no longer there once all of the thread is read. */
export function ThreadFindBar({ find, pane, unloaded }: { find: ThreadFind; pane: HTMLElement | null; unloaded: Unloaded }) {
  const [q, setQ] = useState(find.q);
  const terms = useMemo(() => findTerms(q), [q]);
  const any = anyOf(q);
  const changed = usePaneChanges(pane, true);
  const [current, setCurrent] = useState<string | null>(null);
  const [shown, setShown] = useState<ThreadFind | null>(null);
  const keep = q === find.q ? find.at : null;
  const ids = useMemo(() => (pane ? rowsWith(pane, terms, any, keep) : []), [pane, terms, any, keep, changed]);
  useEffect(() => setQ(find.q), [find]);
  const wanted = shown !== find ? find.at : null;
  useEffect(() => {
    if (pane && wanted && showRow(pane, wanted)) {
      setShown(find);
      setCurrent(wanted);
    }
  }, [pane, changed, wanted, find]);
  const { state, read } = unloaded;
  const reading = !!wanted || terms.length > 0;
  useEffect(() => {
    if (state === "more" && reading) read();
  }, [state, read, reading]);
  const missing = !!wanted && state === "done" && !!pane && !pane.querySelector(`[data-message-id="${CSS.escape(wanted)}"]`);
  const plus = state === "done" ? "" : "+";
  useSearchMarks(pane, terms, current, ids.length, FIND_MARKS);
  const place = current ? ids.indexOf(current) : -1;
  const step = (by: 1 | -1) => {
    if (!pane || !ids.length) return;
    const next = ids[(place < 0 ? (by > 0 ? 0 : ids.length - 1) : place + by + ids.length) % ids.length]!;
    if (showRow(pane, next)) setCurrent(next);
  };
  const close = () => {
    if (pane) for (const was of pane.querySelectorAll("[data-found]")) was.removeAttribute("data-found");
    setThreadFind(null);
  };
  return (
    <div className="thread-find" role="search">
      <label className="threads-search">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-4-4" />
        </svg>
        <input
          autoFocus={!find.at}
          type="search"
          value={q}
          placeholder="Search this thread"
          aria-label="Search this thread"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
            } else if (e.key === "Enter" || e.key === "ArrowDown") {
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              step(-1);
            }
          }}
        />
        <span className="thread-find-count faint small" aria-live="polite">
          {countOf({ missing, failed: state === "failed" && reading && (!ids.length || !!wanted), terms: terms.length, found: ids.length, place, plus })}
        </span>
      </label>
      <button type="button" className="threads-icon-btn" aria-label="Earlier match" title="Earlier match" disabled={!ids.length} onClick={() => step(-1)}>
        ↑
      </button>
      <button type="button" className="threads-icon-btn" aria-label="Later match" title="Later match" disabled={!ids.length} onClick={() => step(1)}>
        ↓
      </button>
      <button type="button" className="threads-icon-btn" aria-label="Stop searching this thread" title="Stop searching this thread" onClick={close}>
        ×
      </button>
    </div>
  );
}
