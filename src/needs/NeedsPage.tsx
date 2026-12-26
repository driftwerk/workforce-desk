import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { agoText } from "../board/ticketRich";
import { useChat } from "../chat/store";
import { hubShown, sender } from "../chat/types";
import { usePlans } from "../crew/planStore";
import type { FloorNeed } from "../floor/merge";
import { listAgain } from "../floor/aside";
import { NeedAnswers, openNeedAt } from "../floor/NeedRow";
import { useWhoName } from "../floor/Row";
import { ask as readFloor, useFloor } from "../floor/store";
import { targetOf } from "../floor/target";
import { useDesk } from "../hub/store";
import { Menu } from "../ui/Menu";
import type { Need, NeedAct } from "./api";
import { setAsideAll, snoozeAll, undoBulk, useBulk } from "./bulk";
import { heldKeyOf, type Shown } from "./list";
import { canSetAside, canSnooze, entriesOf, groupsOf, rawTitleOf, titleOf, type Entry, type GroupId } from "./page";
import { useNeedsRead, useSetAside, useShown } from "./shown";
import { needsMoved, openNeed, READ_EVERY_MS, settleNeed, undoNeed, useNeedsYou, usePageLeft } from "./store";
import { backAt, KIND_LABEL, SNOOZES } from "./words";
import "../styles/needs.css";

/** Every line of the list is this tall, so only those in sight are drawn. */
export const LINE_H = 34;

/** Where line `at` of the list sits. */
const placed = (at: number) => ({ top: at * LINE_H, height: LINE_H });
/** How many lines past those in sight are drawn each way. */
const OVERSCAN = 8;
/** How tall the list is taken to be before it has been measured. */
const FIRST_H = 720;

/** What a row says after its title: who it is from, or what it is, and
 *  until when it is snoozed. */
export const fromOf = (need: Need): string =>
  [need.source ?? KIND_LABEL[need.kind], need.state === "snoozed" && need.snoozedUntil ? `until ${backAt(need.snoozedUntil)}` : null].filter(Boolean).join(" · ");

/** How long it has waited, short. */
const waited = (since: string, now: number): string => agoText(since, now).replace(/ ago$/, "");

/** Answers `need` of `hubId` as `act`, its floor read again after. */
const settle = (hubId: string, need: Need, act: NeedAct): void => void settleNeed(hubId, need, act).finally(() => readFloor([hubId]));

/** What answers an item in one click: its choices (Desk's suggestion
 *  first in weight), Done for what only you can do, and Wake for one
 *  snoozed. A plan of this computer's hub is looked at on its card first,
 *  so until then its row only opens it. */
export function ItemAnswers({ hubId, need }: { hubId: string; need: Need }) {
  const refused = useNeedsYou((s) => s.refused[heldKeyOf(hubId, need.id)]);
  const local = useChat((s) => !!s.hubs.find((h) => h.id === hubId)?.local);
  const looked = usePlans((s) => !need.plan || !local || (s.seen[need.plan.id] ?? 0) >= need.plan.revision);
  return (
    <span className="need-row-acts">
      {need.state === "snoozed" ? (
        <button type="button" className="btn btn-sm" aria-label={`Wake ${need.title}`} onClick={() => settle(hubId, need, { act: "wake" })}>
          Wake
        </button>
      ) : (
        <>
          {looked &&
            need.choices.map((c) => (
              <button
                key={c.label}
                type="button"
                className={`btn btn-sm${c.suggested ? " btn-signal" : ""}`}
                title={c.then}
                aria-label={`${c.label}: ${need.title}`}
                onClick={() => settle(hubId, need, { act: "answer", answer: c.label })}
              >
                {c.label}
              </button>
            ))}
          {need.forYou && (
            <button type="button" className={`btn btn-sm${need.choices.length ? "" : " btn-signal"}`} aria-label={`Done: ${need.title}`} onClick={() => settle(hubId, need, { act: "done" })}>
              Done
            </button>
          )}
        </>
      )}
      {refused && (
        <span className="small state-blocked need-refused" role="alert">
          {refused}
        </span>
      )}
    </span>
  );
}

/** What lists again a need that was set aside, wherever it was. */
function AsideAnswers({ need }: { need: FloorNeed }) {
  const problem = useFloor((s) => s.problems[need.key]);
  return (
    <span className="need-row-acts">
      <button type="button" className="btn btn-sm" aria-label={`Undo: ${need.ask}`} disabled={need.stale} onClick={() => listAgain(need)}>
        Undo
      </button>
      {problem && (
        <span className="small state-blocked need-refused" role="alert">
          {problem}
        </span>
      )}
    </span>
  );
}

/** What a row of the list says and does: its title, whom it is from, what
 *  opens it, and what answers it. */
interface Said {
  from: string;
  open?: () => void;
  answers: ReactNode;
}

/** A need a session or agent stopped on: it opens where it is, and is
 *  answered from its row, woken by the list's copy that put it off, or
 *  listed again once it was set aside. */
const useNeedSaid = (need: FloorNeed, shown: Shown, aside: boolean): Said => {
  const { item, snoozed } = shown;
  const rooms = useDesk((s) => s.rooms);
  const hubs = useChat((s) => s.hubs);
  const name = useWhoName(need);
  const target = targetOf(need, rooms);
  return {
    from: [sender(name, hubShown(hubs, need.hubId)), snoozed && item?.snoozedUntil ? `until ${backAt(item.snoozedUntil)}` : null].filter(Boolean).join(" · "),
    open: target ? () => openNeedAt(need, target) : item ? () => openNeed(need.hubId, item.id) : undefined,
    answers: aside ? <AsideAnswers need={need} /> : snoozed && item ? <ItemAnswers hubId={need.hubId} need={item} /> : <NeedAnswers need={need} onNotNeeded={() => void setAsideAll([shown])} compact />,
  };
};

function NeedLine({ shown, need, ...line }: LineProps & { need: FloorNeed }) {
  return <Line shown={shown} said={useNeedSaid(need, shown, !line.onPick)} {...line} />;
}

function ItemLine({ shown, item, ...line }: LineProps & { item: Need }) {
  const hubs = useChat((s) => s.hubs);
  const from = sender(fromOf(item), hubShown(hubs, shown.hubId));
  return <Line shown={shown} said={{ from, open: () => openNeed(shown.hubId, item.id), answers: <ItemAnswers hubId={shown.hubId} need={item} /> }} {...line} />;
}

interface LineProps {
  shown: Shown;
  at: number;
  active: boolean;
  picked: boolean;
  now: number;
  /** Absent for what was set aside, which is only listed again. */
  onPick?: () => void;
  onFocus: () => void;
}

/** The room of a box, on a line that is never picked. */
const NoCheck = () => <input type="checkbox" className="need-check need-check-none" tabIndex={-1} aria-hidden="true" disabled />;

/** One row: picked with its box, opened by a click, answered by what shows
 *  on it while it is pointed at or has focus. */
function Line({ shown, said, at, active, picked, now, onPick, onFocus }: LineProps & { said: Said }) {
  const title = titleOf(shown);
  return (
    <li className={`need-line${picked ? " picked" : ""}`} data-at={at} style={placed(at)} onFocus={onFocus}>
      {onPick ? <input type="checkbox" className="need-check" tabIndex={-1} checked={picked} aria-label={`Pick ${title}`} onChange={onPick} /> : <NoCheck />}
      <button
        type="button"
        className="need-line-open"
        tabIndex={active ? 0 : -1}
        title={rawTitleOf(shown)}
        aria-disabled={!said.open || undefined}
        onClick={() => said.open?.()}
      >
        <span className={`dot ${shown.blocking && !shown.snoozed ? "dot-blocked" : "dot-none"}`} aria-hidden="true" />
        <span className="need-line-title">{title}</span>
        <span className="need-line-from">{said.from}</span>
        <span className="need-line-age">{waited(shown.since, now)}</span>
      </button>
      <span className="need-line-acts">{said.answers}</span>
    </li>
  );
}

function Row(props: LineProps) {
  const { need, item } = props.shown;
  return need ? <NeedLine need={need} {...props} /> : <ItemLine item={item!} {...props} />;
}

/** A group's head: it folds or opens its rows, and its box picks them all,
 *  those folded away too. */
function Head({
  entry,
  at,
  active,
  picked,
  onFold,
  onPick,
  onFocus,
}: {
  entry: Extract<Entry, { kind: "head" }>;
  at: number;
  active: boolean;
  picked: number;
  onFold: () => void;
  onPick?: () => void;
  onFocus: () => void;
}) {
  const { group, open } = entry;
  const all = group.rows.length;
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = picked > 0 && picked < all;
  }, [picked, all]);
  return (
    <li className="need-group-line" data-at={at} style={placed(at)} onFocus={onFocus}>
      {onPick ? (
        <input
          ref={box}
          type="checkbox"
          className="need-check"
          tabIndex={-1}
          checked={picked === all}
          aria-label={`Pick all ${all} in ${group.label}`}
          onChange={onPick}
        />
      ) : (
        <NoCheck />
      )}
      <button
        type="button"
        className="need-group-toggle"
        tabIndex={active ? 0 : -1}
        aria-label={`${group.label} (${all})`}
        aria-expanded={open}
        onClick={onFold}
      >
        <span className={`grp-chevron ${open ? "open" : ""}`} aria-hidden="true">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M3 2l4 3-4 3" />
          </svg>
        </span>
        <span className="need-group-name">{group.label}</span>
        <span className="need-group-count">{all}</span>
      </button>
    </li>
  );
}

/** The lines in sight of `scroller`, of `count` lines `LINE_H` tall, with
 *  some to spare each way. */
function useInSight(count: number) {
  const scroller = useRef<HTMLDivElement>(null);
  const [sight, setSight] = useState({ top: 0, height: 0 });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = usePageLeft.getState().top;
    const update = () => {
      usePageLeft.setState({ top: el.scrollTop });
      setSight({ top: el.scrollTop, height: el.clientHeight });
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const resized = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    resized?.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      resized?.disconnect();
    };
  }, []);
  const height = sight.height || FIRST_H;
  const first = Math.max(0, Math.floor(sight.top / LINE_H) - OVERSCAN);
  const last = Math.min(count, Math.ceil((sight.top + height) / LINE_H) + OVERSCAN);
  /** Scrolls line `at` into sight. */
  const reveal = (at: number) => {
    const el = scroller.current;
    if (!el) return;
    const top = at * LINE_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + LINE_H > el.scrollTop + (el.clientHeight || FIRST_H)) el.scrollTop = top + LINE_H - (el.clientHeight || FIRST_H);
  };
  return { scroller, first, last, reveal };
}

/** What keeps a line the same line as rows come and go above it. */
const entryKey = (e: Entry): string => (e.kind === "head" ? e.group.id : e.shown.key);

/** The list: every group's head and its rows, drawn only where in sight,
 *  and the line keys move to, wherever it is.
 *  ↑ ↓ Home End move between lines, Space picks one (a head, its group),
 *  Enter opens a row or folds a head, and Escape lets go of what is picked. */
function List({
  entries,
  picked,
  now,
  onFold,
  onPick,
  onUnpick,
}: {
  entries: Entry[];
  picked: ReadonlySet<string>;
  now: number;
  onFold: (id: GroupId) => void;
  onPick: (rows: readonly Shown[]) => void;
  onUnpick: () => void;
}) {
  const [active, setActive] = useState<{ key: string; at: number }>({ key: "", at: 0 });
  const moved = useRef(false);
  /** Focus is in the list, or was on a line that has since gone. */
  const within = useRef(false);
  const { scroller, first, last, reveal } = useInSight(entries.length);
  const found = entries.findIndex((e) => entryKey(e) === active.key);
  const at = found >= 0 ? found : Math.max(0, Math.min(active.at, entries.length - 1));
  const activeKey = entries[at] ? entryKey(entries[at]) : "";
  useEffect(() => {
    const el = scroller.current;
    const lost = within.current && document.activeElement === document.body;
    if (!moved.current && !lost) return;
    moved.current = false;
    el?.querySelector<HTMLElement>(`[data-at="${at}"] [tabindex="0"]`)?.focus({ preventScroll: true });
  }, [at, activeKey, scroller]);
  const move = (to: number) => {
    const next = Math.max(0, Math.min(entries.length - 1, to));
    if (entryKey(entries[next]!) === activeKey) return;
    moved.current = true;
    reveal(next);
    setActive({ key: entryKey(entries[next]!), at: next });
  };
  const groupOf = (e: Entry): GroupId => (e.kind === "row" ? e.group : e.group.id);
  /** What picking `e` picks: nothing of what was set aside. */
  const pickOf = (e: Entry): (() => void) | undefined => (groupOf(e) === "aside" ? undefined : () => onPick(e.kind === "row" ? [e.shown] : e.group.rows));
  const onKey = (e: KeyboardEvent) => {
    if (!(e.target instanceof HTMLElement) || !e.target.matches(".need-line-open, .need-group-toggle")) return;
    const from = Number(e.target.closest<HTMLElement>("[data-at]")?.dataset.at);
    const entry = entries[from];
    if (!entry) return;
    const page = Math.max(1, Math.floor((scroller.current?.clientHeight || FIRST_H) / LINE_H) - 1);
    const to = { ArrowDown: from + 1, ArrowUp: from - 1, Home: 0, End: entries.length - 1, PageDown: from + page, PageUp: from - page }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      move(to);
    } else if (e.key === " ") {
      e.preventDefault();
      pickOf(entry)?.();
    } else if (e.key === "Escape" && picked.size) {
      e.preventDefault();
      onUnpick();
    } else if (e.key === "Enter" && entry.kind === "head") {
      e.preventDefault();
      onFold(entry.group.id);
    }
  };
  const pickedOf = (rows: readonly Shown[]) => rows.filter((s) => picked.has(s.key)).length;
  return (
    <div
      ref={scroller}
      className="needs-scroll"
      onFocus={() => (within.current = true)}
      onBlur={(e) => (within.current = e.currentTarget.contains(e.relatedTarget))}
    >
      <ul className="needs-lines" aria-label="What needs you" data-picking={picked.size > 0 || undefined} style={{ height: entries.length * LINE_H }} onKeyDown={onKey}>
        {[...(at < first || at >= last ? [at] : []), ...Array.from({ length: Math.max(0, last - first) }, (_, i) => first + i)].map((n) => {
          const entry = entries[n]!;
          const focus = () => setActive({ key: entryKey(entry), at: n });
          return entry.kind === "head" ? (
            <Head
              key={entry.group.id}
              entry={entry}
              at={n}
              active={n === at}
              picked={pickedOf(entry.group.rows)}
              onFold={() => onFold(entry.group.id)}
              onPick={pickOf(entry)}
              onFocus={focus}
            />
          ) : (
            <Row key={entry.shown.key} shown={entry.shown} at={n} active={n === at} picked={picked.has(entry.shown.key)} now={now} onPick={pickOf(entry)} onFocus={focus} />
          );
        })}
      </ul>
    </div>
  );
}

/** What was just settled here, a while, with Undo: one row's answer, or
 *  what was done to many at once. */
function Settled() {
  const undoable = Object.entries(useNeedsYou((s) => s.undoable));
  const refused = useNeedsYou((s) => s.refused);
  const bulk = useBulk((s) => s.last);
  if (!undoable.length && !bulk) return null;
  return (
    <ul className="needs-settled" aria-label="Just settled">
      {bulk && (
        <li className="need-undo small">
          <span className="need-undo-text" role="status">
            <span aria-hidden="true">✓ </span>
            {bulk.said}
          </span>
          {(bulk.items.length > 0 || bulk.needs.length > 0 || bulk.tells.length > 0) && (
            <button type="button" className="link" onClick={() => void undoBulk()}>
              Undo
            </button>
          )}
          {bulk.refused && (
            <span className="state-blocked need-refused" role="alert">
              {bulk.refused}
            </span>
          )}
        </li>
      )}
      {undoable.map(([key, h]) => (
        <li key={key} className="need-undo small">
          <span className="need-undo-text" role="status">
            <span aria-hidden="true">✓ </span>
            {h.need.result ?? h.need.title}
          </span>
          <button type="button" className="link" aria-label={`Undo: ${h.need.title}`} onClick={() => void undoNeed(h)}>
            Undo
          </button>
          {refused[key] && (
            <span className="state-blocked need-refused" role="alert">
              {refused[key]}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** What is picked, and what can be done to it all at once: set aside as
 *  not needed, or snoozed, each saying how many of those picked it takes. */
function Picked({ rows, onDone }: { rows: readonly Shown[]; onDone: (rows: readonly Shown[]) => void }) {
  const [snoozeAt, setSnoozeAt] = useState<{ x: number; y: number } | null>(null);
  const snoozeBtn = useRef<HTMLButtonElement>(null);
  const aside = rows.filter(canSetAside);
  const snoozable = rows.filter(canSnooze);
  return (
    <div className="needs-picked" role="toolbar" aria-label="What is picked">
      <span className="needs-picked-count">{rows.length} picked</span>
      <button
        type="button"
        className="btn btn-sm"
        disabled={!aside.length}
        title={aside.length < rows.length ? `${rows.length - aside.length} of them need a decision, so they stay` : undefined}
        onClick={() => {
          onDone(aside);
          void setAsideAll(aside);
        }}
      >
        Not needed{aside.length < rows.length ? ` (${aside.length})` : ""}
      </button>
      <button
        ref={snoozeBtn}
        type="button"
        className="btn btn-sm"
        aria-haspopup="menu"
        aria-expanded={!!snoozeAt}
        disabled={!snoozable.length}
        onClick={() => {
          const r = snoozeBtn.current?.getBoundingClientRect();
          setSnoozeAt({ x: r?.left ?? 0, y: r?.bottom ?? 0 });
        }}
      >
        Snooze{snoozable.length < rows.length ? ` (${snoozable.length})` : ""} ▾
      </button>
      {snoozeAt && (
        <Menu
          label="Snooze"
          at={snoozeAt}
          entries={SNOOZES.map(({ until, label }) => ({
            kind: "item",
            label,
            onSelect: () => {
              onDone(snoozable);
              void snoozeAll(snoozable, until);
            },
          }))}
          onClose={(refocus) => {
            if (refocus) snoozeBtn.current?.focus();
            setSnoozeAt(null);
          }}
        />
      )}
      <button type="button" className="link small" onClick={() => onDone(rows)}>
        Clear
      </button>
    </div>
  );
}

/** Reads again what couldn't be read of the hubs `ids`. */
const tryAgain = (ids: readonly string[]): void =>
  useChat
    .getState()
    .hubs.filter((h) => ids.includes(h.id))
    .forEach((hub) => {
      void needsMoved(hub);
      void useFloor.getState().load(hub.id);
    });

/** Needs you's page: everything that waits on you across your hubs, a
 *  plain line each, grouped and folded so hundreds stay easy to go
 *  through; picked many at a time to set aside or snooze; what was set aside
 *  lately last, to list again; the hubs that couldn't be read said once,
 *  quietly, with Retry. */
export function NeedsPage() {
  const shown = useShown();
  const aside = useSetAside();
  const { failed, known } = useNeedsRead();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), READ_EVERY_MS);
    return () => clearInterval(t);
  }, []);
  const open = usePageLeft((s) => s.open);
  const [picks, setPicks] = useState<ReadonlySet<string>>(new Set());
  const groups = useMemo(() => groupsOf(shown, now, aside), [shown, now, aside]);
  const entries = useMemo(() => entriesOf(groups, open), [groups, open]);
  const picked = useMemo(() => shown.filter((s) => picks.has(s.key)), [shown, picks]);
  const pickedKeys = useMemo(() => new Set(picked.map((s) => s.key)), [picked]);
  const waiting = shown.filter((s) => !s.snoozed);
  const fold = (id: GroupId) => {
    const group = groups.find((g) => g.id === id);
    if (group) usePageLeft.setState((s) => ({ open: { ...s.open, [id]: !(s.open[id] ?? !group.folded) } }));
  };
  const pick = (rows: readonly Shown[]) =>
    setPicks((was) => {
      const all = rows.every((s) => was.has(s.key));
      return new Set(all ? [...was].filter((k) => !rows.some((s) => s.key === k)) : [...was, ...rows.map((s) => s.key)]);
    });
  const unpick = (rows: readonly Shown[]) => {
    const gone = new Set(rows.map((s) => s.key));
    setPicks((was) => new Set([...was].filter((k) => !gone.has(k))));
  };
  return (
    <main className="room needs-view needs-page" aria-label="Needs you">
      <header className="page-head">
        <h1>Needs you</h1>
        {waiting.length > 0 && <span className={`chip ${waiting.some((s) => s.blocking) ? "warn" : "sig"}`}>{waiting.length} waiting</span>}
      </header>
      {failed.length > 0 && (
        <p className="needs-unread small faint" title={failed.map((f) => `${f.hub.label}: ${f.why}`).join("\n")}>
          Couldn’t check {failed.map((f) => f.hub.label).join(", ")}.{" "}
          <button type="button" className="link small" onClick={() => tryAgain(failed.map((f) => f.hub.id))}>
            Retry
          </button>
        </p>
      )}
      <Settled />
      {picked.length > 0 && <Picked rows={picked} onDone={unpick} />}
      {!shown.length && !failed.length && <p className="needs-none small faint">{known ? "Nothing needs you." : "Reading what needs you…"}</p>}
      {entries.length > 0 && <List entries={entries} picked={pickedKeys} now={now} onFold={fold} onPick={pick} onUnpick={() => setPicks(new Set())} />}
    </main>
  );
}
