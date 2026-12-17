import { useId, useState, type ReactNode } from "react";
import type { BriefItem, Roundup, RoundupSection, RoundupSectionKey, Said, SessionLink } from "../hub/types";
import { openSession } from "../overview/people";
import { Row } from "./Brief";
import { UNDO_LABEL, useUndo } from "./undo";
import { useDesk } from "../hub/store";

// The boss's updates as a teammate writes them. Shape A: each piece of work
// in a headline sentence, one or two more with its ids in brackets after,
// what wasn't checked, its session's link, and what the boss did (folded).
// Shape C, the roundup: a card that leads with its headline and its counts,
// then what needs you with its answers, what happened by session, what it
// decided for you (folded, each with its Undo) and the routine it left out.

const clock = (iso?: string | null): string => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
};

/** "(MAN-632, MAN-637)", after the words; nothing with no ids. */
const idsOf = (ids?: string[]): string => (ids?.length ? `(${ids.join(", ")})` : "");

/** "Open the session (MAN-632, closed) ›": opens it beside the chat; a
 *  closed one opens read-only, with Resume. */
export function OpenSession({ link, short = false }: { link: SessionLink; short?: boolean }) {
  const label = short ? link.name : `Open the session (${link.name}${link.closed ? ", closed" : ""})`;
  return (
    <button type="button" className="link said-open" onClick={() => openSession(link.sessionId)}>
      {label} ›
    </button>
  );
}

/** How many of a session's decisions are shown before "N more" (the
 *  notable ones are shown however many), as the hub's text says them. */
export const SHOWN = 4;

/** The decisions of `did` (the newest first) shown before "N more": every
 *  notable one, and the newest of the rest up to {@link SHOWN}, in order. */
export function shownOf(did: readonly BriefItem[]): { shown: BriefItem[]; more: number } {
  let room = Math.max(0, SHOWN - did.filter((i) => i.notable).length);
  const shown: BriefItem[] = [];
  for (const i of did) {
    if (i.notable) shown.push(i);
    else if (room > 0) {
      room -= 1;
      shown.push(i);
    }
  }
  return { shown, more: did.length - shown.length };
}

/** A session's decisions, each with its Undo: the first few and the notable
 *  ones, the rest behind "N more · Show". */
function Decisions({ did, id }: { did: readonly BriefItem[]; id?: string }) {
  const [all, setAll] = useState(false);
  const own = useId();
  const list = id ?? own;
  const { shown, more } = shownOf(did);
  if (!did.length) return null;
  return (
    <>
      <ul className="brief-items said-did-list" id={list}>
        {(all ? did : shown).map((i) => (
          <Row key={i.id} item={i} />
        ))}
      </ul>
      {more > 0 && (
        <p className="rnd-meta faint small">
          <button type="button" className="link" aria-expanded={all} aria-controls={list} onClick={() => setAll((a) => !a)}>
            {all ? "Fewer ‹" : `${more} more · Show ›`}
          </button>
        </p>
      )}
    </>
  );
}

/** How many decisions `did` stands for: a folded run's line counts every
 *  one it folds. */
const countOf = (did: readonly BriefItem[]): number => did.reduce((n, i) => n + (i.folded ?? 1), 0);

/** "What I did · 3 ›": the boss's own steps on it, each with its Undo. */
function WhatIDid({ did }: { did: readonly BriefItem[] }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  if (!did.length) return null;
  const count = countOf(did);
  return (
    <>
      <button type="button" className="link said-did" aria-expanded={open} aria-controls={list} onClick={() => setOpen((o) => !o)}>
        What I did · {count} {open ? "‹" : "›"}
      </button>
      {open && <Decisions did={did} id={list} />}
    </>
  );
}

/** One piece of work, shape A. */
export function SaidItem({ said }: { said: Said }) {
  const ids = idsOf(said.ids);
  return (
    <article className={`said said-${said.kind ?? "progress"}`}>
      <p className="said-head">{said.headline}</p>
      {(said.body || ids) && (
        <p className="said-body">
          {said.body}
          {said.body && ids ? " " : ""}
          {ids && <span className="said-ids">{ids}</span>}
        </p>
      )}
      {said.notChecked && (
        <div className="said-gap">
          <span className="said-gap-label">Not checked</span>
          <p>{said.notChecked}</p>
        </div>
      )}
      {(said.session || (said.did?.length ?? 0) > 0) && (
        <div className="said-links">
          {said.session && <OpenSession link={said.session} />}
          {said.session && (said.did?.length ?? 0) > 0 && <span className="faint"> · </span>}
          <WhatIDid did={said.did ?? []} />
        </div>
      )}
    </article>
  );
}

export function SaidList({ said }: { said: readonly Said[] }) {
  return (
    <div className="said-list">
      {said.map((s, i) => (
        <SaidItem key={s.session?.sessionId ?? `s${i}`} said={s} />
      ))}
    </div>
  );
}

const DECIDED = "→";

/** A decision it made without you: what, why, when, its session, and its
 *  Undo. */
function Decided({ line }: { line: Said }) {
  const connected = useDesk((s) => !!s.hub);
  const [why, setWhy] = useState(false);
  const item = line.did?.[0];
  const { undone, isUndone, fixed, busy, problem, undo } = useUndo(item?.id ?? "", false);
  const can = !!item?.undo && !isUndone && !fixed;
  const ids = idsOf(line.ids);
  // What it did, word for word ("Told the session: …"), on asking.
  const detail = item?.detail ?? null;
  return (
    <li className="rnd-line">
      <span className="rnd-mark decided" aria-hidden>
        {DECIDED}
      </span>
      <div className="rnd-text">
        <p>
          <span className={isUndone ? "dec-undone" : "rnd-what"}>{line.headline}</span>
          {ids && <span className="said-ids"> {ids}</span>}
          {/* Its "because …", always: the design's one line of why. */}
          {line.body && <span className="brief-why"> {line.body}</span>}
        </p>
        {why && detail && <p className="faint small">{detail}</p>}
        <p className="rnd-meta faint small">
          {clock(line.at)}
          {line.session && (
            <>
              {" · "}
              <OpenSession link={line.session} short />
            </>
          )}
          {detail && (
            <>
              {" · "}
              <button type="button" className="link" aria-expanded={why} onClick={() => setWhy((w) => !w)}>
                {why ? "Less" : "Why?"}
              </button>
            </>
          )}
          {can && item?.undo && (
            <>
              {" · "}
              <button
                type="button"
                className="link"
                disabled={busy || !connected}
                aria-label={`${UNDO_LABEL[item.undo]}: ${line.headline}`}
                onClick={() => void undo()}
              >
                {UNDO_LABEL[item.undo]}
              </button>
            </>
          )}
          {isUndone && <span role="status"> · {undone ? `Undone: ${undone}.` : "Undone."}</span>}
          {problem && (
            <span className="state-blocked" role="alert">
              {" "}
              {problem}
            </span>
          )}
        </p>
      </div>
    </li>
  );
}

/** One session's decisions without you, one entry ("Billing Migration ·
 *  14 decisions, 17:05–17:56"): its session, and under it each decision
 *  with its Undo, the first few and the notable ones, the rest behind "N
 *  more · Show". */
function SessionDecided({ line }: { line: Said }) {
  return (
    <li className="rnd-line">
      <span className="rnd-mark decided" aria-hidden>
        {DECIDED}
      </span>
      <div className="rnd-text">
        <p>
          <span className="rnd-what">{line.headline}</span>
          {line.body && <span className="brief-why"> {line.body}</span>}
        </p>
        {line.session && (
          <p className="rnd-meta faint small">
            <OpenSession link={line.session} short />
          </p>
        )}
        <Decisions did={line.did ?? []} />
      </div>
    </li>
  );
}

/** A run of routine decisions, one line ("Allowed web 16 times, 09:05–09:15:
 *  test and fixture edits, and local test runs."), each of them on "Show
 *  all". */
function Run({ line, decided = false }: { line: Said; decided?: boolean }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const did = line.did ?? [];
  return (
    <li className="rnd-line">
      <span className={`rnd-mark${decided ? " decided" : ""}`} aria-hidden>
        {decided ? DECIDED : "·"}
      </span>
      <div className="rnd-text">
        <p>{line.headline}</p>
        <p className="rnd-meta faint small">
          {line.session && <OpenSession link={line.session} short />}
          {line.session && did.length > 0 && " · "}
          {did.length > 0 && (
            <button type="button" className="link" aria-expanded={open} aria-controls={list} onClick={() => setOpen((o) => !o)}>
              {open ? "Hide ‹" : "Show all ›"}
            </button>
          )}
        </p>
        {open && (
          <ul className="brief-items said-did-list" id={list}>
            {did.map((i) => (
              <Row key={i.id} item={i} />
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

/** "16 routine things · Show": what it left out, as runs, on asking; an
 *  older hub's count says to ask. */
function Routine({ count, runs, decided }: { count: number; runs: readonly Said[]; decided: boolean }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const things = count === 1 ? "1 routine thing" : `${count} routine things`;
  if (!runs.length)
    return (
      <p className="faint small">
        {decided ? "Only decisions that merge, release, delete, spend, override a session or set something to happen later are listed. " : ""}
        {count === 1 ? "1 routine one" : `${count} routine ones`} (nudges, restarts, waits): ask “what else did you decide?”
      </p>
    );
  return (
    <div className="rnd-routine">
      <p className="faint small">
        {things} ·{" "}
        <button type="button" className="link" aria-expanded={open} aria-controls={list} onClick={() => setOpen((o) => !o)}>
          {open ? "Hide ‹" : "Show ›"}
        </button>
      </p>
      {open && (
        <ul className="rnd-lines" id={list}>
          {runs.map((r, i) => (
            <Run key={r.did?.[0]?.id ?? i} line={r} />
          ))}
        </ul>
      )}
    </div>
  );
}

type Happening = Exclude<RoundupSectionKey, "decided">;

/** The parts of what happened, in the order the card says them. */
const HAPPENED: readonly Happening[] = ["finished", "worthKnowing", "stillGoing"];

const linesOf = (r: Roundup, key: RoundupSectionKey): readonly Said[] => r.sections.find((s) => s.key === key)?.lines ?? [];

/** How many decisions a line of "Decided without you" stands for: a
 *  session's, each of its own; a run, each it folds; any other, one. */
const decisionsIn = (l: Said): number => l.decisions ?? Math.max(1, countOf(l.did ?? []));

const decidedIn = (r: Roundup): number => linesOf(r, "decided").reduce((n, l) => n + decisionsIn(l), 0);

/** The card's counts, each only when it has some: what waits on you
 *  (`waiting`, still open), what finished, what is worth knowing, what is
 *  still going, and what it decided for you. */
export const tallyOf = (r: Roundup, waiting: number): { key: RoundupSectionKey; n: number; said: string }[] =>
  [
    { key: "upToYou" as const, n: waiting, said: "needs you" },
    { key: "finished" as const, n: linesOf(r, "finished").length, said: "finished" },
    { key: "worthKnowing" as const, n: linesOf(r, "worthKnowing").length, said: "worth knowing" },
    { key: "stillGoing" as const, n: linesOf(r, "stillGoing").length, said: "working" },
    { key: "decided" as const, n: decidedIn(r), said: "decided for you" },
  ].filter((t) => t.n > 0);

/** `text` without `name` leading it, as it reads under that name: "Search
 *  index finished a turn" under "Search index" says "Finished a turn". */
const unnamed = (text: string, name: string): string => {
  const rest = text.startsWith(`${name} `) ? text.slice(name.length + 1).trimStart() : text;
  return rest && rest.charAt(0).toUpperCase() + rest.slice(1);
};

/** One thing that happened: its session's name (else its words) first, its
 *  time, what it says, its ids, and its session's link. */
function Happened({ line, kind }: { line: Said; kind: Happening }) {
  const link = line.session;
  const text = [link ? unnamed(line.headline, link.name) : "", line.body ?? ""].filter(Boolean).join(" ");
  const when = clock(line.at);
  const ids = (line.ids ?? []).filter((id) => id !== link?.name);
  return (
    <li className={`rnd-item rnd-item-${kind}`}>
      <span className="rnd-dot" aria-hidden />
      <span className="rnd-item-title">{link?.name ?? line.headline}</span>
      {when && <span className="rnd-item-at">{when}</span>}
      {text && <p className="rnd-item-text">{text}</p>}
      {line.notChecked && <p className="rnd-item-text">Not checked: {line.notChecked}</p>}
      {(ids.length > 0 || link) && (
        <span className="rnd-item-links">
          {ids.map((id) => (
            <span key={id} className="chip">
              {id}
            </span>
          ))}
          {link && (
            <button
              type="button"
              className="chip rnd-open"
              aria-label={`Open the session (${link.name}${link.closed ? ", closed" : ""})`}
              onClick={() => openSession(link.sessionId)}
            >
              Open session ›
            </button>
          )}
        </span>
      )}
    </li>
  );
}

function Items({ lines, kind }: { lines: readonly Said[]; kind: Happening }) {
  return (
    <ul className="rnd-items">
      {lines.map((l, i) => (
        <Happened key={`${l.session?.sessionId ?? ""}:${i}`} line={l} kind={kind} />
      ))}
    </ul>
  );
}

/** What happened, by what it means: finished, worth knowing, still going. */
function WhatHappened({ roundup }: { roundup: Roundup }) {
  const head = useId();
  const parts = HAPPENED.flatMap((key) => roundup.sections.filter((s) => s.key === key && s.lines.length > 0).map((s) => ({ ...s, key })));
  if (!parts.length) return null;
  return (
    <section className="rnd-happened" aria-labelledby={head}>
      <span className="sec-label" id={head}>
        What happened
      </span>
      {parts.map((s) => (
        <section key={s.key} className="rnd-group" aria-label={s.title}>
          <Items lines={s.lines} kind={s.key} />
        </section>
      ))}
    </section>
  );
}

/** What it decided for you, folded to one line that counts them and says
 *  the first few; open, each with its Undo. */
function DecidedFold({ section, n, boss }: { section: RoundupSection; n: number; boss?: string }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const things = n === 1 ? "1 thing" : `${n} things`;
  return (
    <section className="rnd-decided" aria-label={section.title}>
      <button type="button" className="rnd-fold" aria-expanded={open} aria-controls={list} onClick={() => setOpen((o) => !o)}>
        <svg className="rnd-fold-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <path d="M9 6l6 6-6 6" />
        </svg>
        <span className="rnd-fold-text">
          <b>
            {things} {boss ? `${boss} decided` : "decided"} for you
          </b>
          {" · "}
          {section.lines.map((l) => l.headline.replace(/\.$/, "")).join("; ")}
        </span>
      </button>
      {open && (
        <ul className="rnd-lines" id={list}>
          {section.lines.map((l, i) =>
            l.decisions != null ? (
              <SessionDecided key={`${l.session?.sessionId ?? "crew"}:${i}`} line={l} />
            ) : l.kind === "routine" ? (
              <Run key={l.did?.[0]?.id ?? i} line={l} decided />
            ) : (
              <Decided key={l.did?.[0]?.id ?? i} line={l} />
            ),
          )}
        </ul>
      )}
    </section>
  );
}

/** Shape C, as a card: "Roundup · 12:00 – 14:00 · next 16:00", the line
 *  that matters most and its counts; what needs you (`needs`, laid out with
 *  its answers, `waiting` of it still open; else the roundup's own lines);
 *  what happened; what it decided for you; the routine; and `children`, what
 *  the update says beside it. */
export function RoundupBody({
  roundup,
  headline,
  at,
  boss,
  needs,
  waiting = 0,
  footer,
  children,
}: {
  roundup: Roundup;
  headline?: string | null;
  at?: string;
  boss?: string;
  needs?: ReactNode;
  waiting?: number;
  /** Under it all: how the boss reports, and the way to change it. */
  footer?: ReactNode;
  children?: ReactNode;
}) {
  const needsHead = useId();
  const routine = roundup.routine ?? 0;
  const decided = roundup.sections.find((s) => s.key === "decided" && s.lines.length > 0);
  const upToYou = linesOf(roundup, "upToYou");
  const tally = tallyOf(roundup, waiting);
  const until = clock(at);
  const next = clock(roundup.next);
  return (
    <article className="rnd-card" aria-label={until ? `Roundup, ${until}` : "Roundup"}>
      <header className="rnd-head">
        <div className="rnd-when">
          <span className="rnd-badge">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v5l3 2" />
            </svg>
            Roundup
          </span>
          <span className="rnd-span">{until ? `${clock(roundup.since)} – ${until}` : `since ${clock(roundup.since)}`}</span>
          {next && <span className="rnd-next">next {next}</span>}
        </div>
        {headline && <p className="rnd-headline">{headline}</p>}
        {tally.length > 0 && (
          <ul className="rnd-tally" aria-label="In this roundup">
            {tally.map((t) => (
              <li key={t.key} className={`rnd-count rnd-count-${t.key}`}>
                <span className="rnd-dot" aria-hidden />
                {t.n} {t.said}
              </li>
            ))}
          </ul>
        )}
      </header>
      {needs ? (
        <div className="rnd-needs">{needs}</div>
      ) : (
        upToYou.length > 0 && (
          <section className="rnd-needs" aria-labelledby={needsHead}>
            <span className="sec-label" id={needsHead}>
              Needs you
            </span>
            <Items lines={upToYou} kind="upToYou" />
          </section>
        )
      )}
      <WhatHappened roundup={roundup} />
      {decided && <DecidedFold section={decided} n={decidedIn(roundup)} boss={boss} />}
      {routine > 0 && (
        <div className="rnd-rest">
          <Routine count={routine} runs={roundup.runs ?? []} decided={!!decided} />
        </div>
      )}
      <div className="rnd-rest">{children}</div>
      {footer && <footer className="rnd-foot">{footer}</footer>}
    </article>
  );
}
