import { RichMarkdown } from "@workforce/rich";
import { useId, useMemo, useState, type ReactNode } from "react";
import { useBoard } from "../board/store";
import { useLayout } from "../groups/store";
import type { BriefItem, Roundup, RoundupSection, Said, SessionLink } from "../hub/types";
import { openSession } from "../overview/people";
import { ImageBudget } from "../shell/RemoteImage";
import { Row } from "./Brief";
import { countsOf, gather, HAPPENED, IN_NEEDS_YOU, KIND, leadOf, linesOf, plainWords, tidyWords, unnamed, workOf, type Happening, type Work, type WorkOf } from "./roundup";
import { UNDO_LABEL, useUndo } from "./undo";

// The boss's updates as a teammate writes them. Shape A: each piece of work
// in a headline sentence, one or two more with its ids in brackets after,
// what wasn't checked, its session's link, and what the boss did (folded).
// Shape C, the roundup: a card to read at a glance. A short headline, then
// what needs you and what happened, each counted and gathered by piece of
// work: a line each, its items, answers and links inside once opened. What
// it decided for you (each with its Undo) and the routine fold last.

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
  const [why, setWhy] = useState(false);
  const item = line.did?.[0];
  const { undone, isUndone, fixed, busy, problem, undo, connected } = useUndo(item?.id ?? "", false);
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
          <span className={isUndone ? "dec-undone" : "rnd-what"}>{tidyWords(line.headline)}</span>
          {ids && <span className="said-ids"> {ids}</span>}
          {/* Its "because …", always: the design's one line of why. */}
          {line.body && <span className="brief-why"> {tidyWords(line.body)}</span>}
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
                aria-label={`${UNDO_LABEL[item.undo]}: ${plainWords(line.headline)}`}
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
          <span className="rnd-what">{tidyWords(line.headline)}</span>
          {line.body && <span className="brief-why"> {tidyWords(line.body)}</span>}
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
        <Words text={line.headline} />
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

/** How many decisions a line of "Decided without you" stands for: a
 *  session's, each of its own; a run, each it folds; any other, one. */
const decisionsIn = (l: Said): number => l.decisions ?? Math.max(1, countOf(l.did ?? []));

export const decidedIn = (r: Roundup): number => linesOf(r, "decided").reduce((n, l) => n + decisionsIn(l), 0);

const Chevron = () => (
  <svg className="rnd-fold-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
    <path d="M9 6l6 6-6 6" />
  </svg>
);

/** Words of any length: a short lead in plain words, and the rest of them,
 *  laid out as they were written, on asking. */
export function Words({ text, className, ask = "Read more" }: { text: string; className?: string; ask?: string }) {
  const [open, setOpen] = useState(false);
  const rest = useId();
  const { lead, more } = useMemo(() => leadOf(text), [text]);
  if (!lead) return null;
  return (
    <>
      <p className={className}>{lead}</p>
      {more && (
        <>
          <button type="button" className="link rnd-more" aria-expanded={open} aria-controls={rest} onClick={() => setOpen((o) => !o)}>
            {open ? "Show less" : ask} <span aria-hidden>{open ? "‹" : "›"}</span>
          </button>
          <div className="rnd-rich rich" id={rest} hidden={!open}>
            {open && (
              <ImageBudget>
                <RichMarkdown text={more} />
              </ImageBudget>
            )}
          </div>
        </>
      )}
    </>
  );
}

/** One piece of work: its name, what there is of it and one line that sums
 *  it up; its items under it once opened. They stay once they have been, so
 *  an answer half written is there on opening it again. */
function WorkFold({ work, count, summary, tone, children }: { work: Work; count: string; summary: string; tone: Happening | "settled"; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const inside = useId();
  return (
    <li className={`rnd-work rnd-tone-${tone}`}>
      <button
        type="button"
        className="rnd-work-head"
        aria-expanded={open}
        aria-controls={inside}
        onClick={() => {
          setOpen(!open);
          setOpened(true);
        }}
      >
        <Chevron />
        <span className="rnd-work-name">
          {work.name}
          {work.ticket && <span className="rnd-work-ticket"> {work.ticket}</span>}
        </span>{" "}
        <span className="rnd-work-count">
          <span className="rnd-dot" aria-hidden />
          {count}
        </span>{" "}
        {!open && <span className="rnd-work-sum">{summary}</span>}
      </button>
      <div className="rnd-work-body" id={inside} hidden={!open}>
        {opened && children}
      </div>
    </li>
  );
}

/** One thing that happened: what it is, its session when the piece of work
 *  isn't that alone, its time, what it says, its ids and its session's
 *  link. */
function Happened({ line, kind, work }: { line: Said; kind: Happening; work: Work }) {
  const link = line.session;
  const when = clock(line.at);
  const ids = (line.ids ?? []).filter((id) => id !== link?.name);
  return (
    <li className={`rnd-item rnd-tone-${kind}`}>
      <p className="rnd-item-head">
        <span className="rnd-dot" aria-hidden />
        <span className="rnd-item-kind">{KIND[kind]}</span>
        {link && link.name !== work.name && <span className="rnd-item-session">{link.name}</span>}
        {when && <span className="rnd-item-at">{when}</span>}
      </p>
      <Words className="rnd-item-text" text={saidOf(line)} />
      {line.notChecked && <Words className="rnd-item-text" text={`Not checked: ${line.notChecked}`} />}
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

/** All a line says, under its session's name. */
const saidOf = (line: Said): string => {
  const head = line.session ? unnamed(line.headline, line.session.name) : line.headline;
  // A body after words laid out in lines is a paragraph of its own.
  return [head, line.body ?? ""].filter((t) => t.trim()).join(head.includes("\n") ? "\n\n" : " ");
};

/** Something that waits on you, laid out with its answers by the update. */
export interface Need {
  id: string;
  question: string;
  sessionId?: string | null;
  open: boolean;
  card: ReactNode;
}

type Waits = { need: Need } | { line: Said };

const questionOf = (w: Waits): string => leadOf("need" in w ? w.need.question : saidOf(w.line)).lead;
const waitsStill = (w: Waits): boolean => !("need" in w) || w.need.open;

/** What needs you, first: how much of it, always, and a line for each piece
 *  of work it is about, its questions and their answers inside. */
function NeedsYou({ needs, lines, of }: { needs: readonly Need[]; lines: readonly Said[]; of: WorkOf }) {
  const head = useId();
  // The hub says each laid out question among its lines too.
  const laid = new Set(needs.map((n) => n.question.trim()));
  const elsewhere = lines.filter((l) => IN_NEEDS_YOU.test(l.headline));
  const rest = lines.filter((l) => !elsewhere.includes(l) && !laid.has(l.headline.trim()));
  const all: Waits[] = [...needs.map((need) => ({ need })), ...rest.map((line) => ({ line }))];
  if (!all.length && !elsewhere.length)
    return (
      <p className="rnd-calm">
        <span aria-hidden>✓</span> Nothing needs you
      </p>
    );
  const session = (w: Waits) => {
    if ("line" in w) return w.line.session;
    const id = w.need.sessionId;
    // Its session's name is on the hub's line of the same question.
    const link = lines.find((l) => l.headline.trim() === w.need.question.trim() && l.session)?.session;
    return id ? { sessionId: id, name: link?.name ?? "A session" } : link;
  };
  const waiting = all.filter(waitsStill).length;
  return (
    <section className={`rnd-needs${waiting || elsewhere.length ? "" : " is-settled"}`} aria-labelledby={head}>
      <p className="rnd-sec">
        <span className="sec-label" id={head}>
          Needs you
        </span>
        {all.length > 0 && <span className="rnd-sec-count">{waiting ? `${waiting} waiting` : "All settled"}</span>}
      </p>
      {elsewhere.map((l) => (
        <p key={l.headline} className="rnd-elsewhere">
          {l.headline}
        </p>
      ))}
      {all.length > 0 && (
        <ul className="rnd-works">
          {gather(all, (w) => of(session(w))).map(({ work, items }) => {
            const open = items.filter(waitsStill);
            return (
              <WorkFold
                key={work.key}
                work={work}
                tone={open.length ? "upToYou" : "settled"}
                count={!open.length ? "Settled" : open.length === 1 ? "1 waiting" : `${open.length} waiting`}
                summary={questionOf(open[0] ?? items[0]!)}
              >
                <div className="rnd-asks">
                  {items.map((w, i) =>
                    "need" in w ? (
                      <div key={w.need.id}>{w.need.card}</div>
                    ) : (
                      <ul key={`line:${i}`} className="rnd-items">
                        <Happened line={w.line} kind="upToYou" work={work} />
                      </ul>
                    ),
                  )}
                </div>
              </WorkFold>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** How many pieces of work what happened shows before "N more". */
export const WORKS_SHOWN = 5;

/** What happened, a line for each piece of work, those with something worth
 *  knowing first; past the first few, the rest behind their count. */
function WhatHappened({ roundup, of }: { roundup: Roundup; of: WorkOf }) {
  const [all, setAll] = useState(false);
  const head = useId();
  const list = useId();
  const items = HAPPENED.flatMap((kind) => linesOf(roundup, kind).map((line) => ({ line, kind })));
  if (!items.length) return null;
  const works = gather(items, (i) => of(i.line.session));
  // Never "1 more": it takes no more room than its line.
  const more = works.length > WORKS_SHOWN + 1 ? works.length - WORKS_SHOWN : 0;
  return (
    <section className="rnd-happened" aria-labelledby={head}>
      <p className="rnd-sec">
        <span className="sec-label" id={head}>
          What happened
        </span>
        <span className="rnd-sec-count">{countsOf(items.map((i) => i.kind))}</span>
      </p>
      <ul className="rnd-works" id={list}>
        {(more && !all ? works.slice(0, WORKS_SHOWN) : works).map(({ work, items: its }) => (
          <WorkFold key={work.key} work={work} tone={its[0]!.kind} count={countsOf(its.map((i) => i.kind))} summary={leadOf(saidOf(its[0]!.line)).lead}>
            <ul className="rnd-items">
              {its.map((i, n) => (
                <Happened key={`${i.kind}:${i.line.session?.sessionId ?? ""}:${n}`} line={i.line} kind={i.kind} work={work} />
              ))}
            </ul>
          </WorkFold>
        ))}
      </ul>
      {more > 0 && (
        <button type="button" className="link rnd-more" aria-expanded={all} aria-controls={list} onClick={() => setAll((a) => !a)}>
          {all ? "Show fewer" : `Show ${more} more pieces of work`} <span aria-hidden>{all ? "‹" : "›"}</span>
        </button>
      )}
    </section>
  );
}

/** How many of what it decided its folded line names. */
const NAMED = 3;

/** What it decided for you, folded to one line that counts them and says
 *  the first few; open, each with its Undo. */
function DecidedFold({ section, n, boss }: { section: RoundupSection; n: number; boss?: string }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const things = n === 1 ? "1 thing" : `${n} things`;
  const named = section.lines.slice(0, NAMED).map((l) => leadOf(l.headline).lead.replace(/\.$/, ""));
  return (
    <section className="rnd-decided" aria-label={section.title}>
      <button type="button" className="rnd-fold" aria-expanded={open} aria-controls={list} onClick={() => setOpen((o) => !o)}>
        <Chevron />
        <span className="rnd-fold-text">
          <b>
            {things} {boss ? `${boss} decided` : "decided"} for you
          </b>
          {" · "}
          {named.join("; ")}
          {section.lines.length > NAMED && "; …"}
        </span>
      </button>
      <ul className="rnd-lines" id={list} hidden={!open}>
        {open &&
          section.lines.map((l, i) =>
            l.decisions != null ? (
              <SessionDecided key={`${l.session?.sessionId ?? "crew"}:${i}`} line={l} />
            ) : l.kind === "routine" ? (
              <Run key={l.did?.[0]?.id ?? i} line={l} decided />
            ) : (
              <Decided key={l.did?.[0]?.id ?? i} line={l} />
            ),
          )}
      </ul>
    </section>
  );
}

const NO_NEEDS: readonly Need[] = [];

/** Shape C, as a card: "Roundup · 12:00 – 14:00 · next 16:00" and its
 *  headline; what needs you (`needs`, each laid out with its answers, and
 *  the roundup's own lines); what happened; what it decided for you; the
 *  routine; and `children`, what the update says beside it. */
export function RoundupBody({
  roundup,
  headline,
  at,
  boss,
  needs = NO_NEEDS,
  footer,
  children,
}: {
  roundup: Roundup;
  headline?: string | null;
  at?: string;
  boss?: string;
  needs?: readonly Need[];
  /** Under it all: how the boss reports, and the way to change it. */
  footer?: ReactNode;
  children?: ReactNode;
}) {
  const layout = useLayout();
  const tickets = useBoard((s) => s.tickets);
  const of = useMemo(() => {
    const told = roundup.sections.filter((s) => s.key !== "decided").flatMap((s) => s.lines.map((l) => l.session?.sessionId));
    return workOf([...told, ...needs.map((n) => n.sessionId)].filter((id): id is string => !!id), layout, tickets);
  }, [roundup, needs, layout, tickets]);
  const routine = roundup.routine ?? 0;
  const decided = roundup.sections.find((s) => s.key === "decided" && s.lines.length > 0);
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
        {headline && <Words className="rnd-headline" text={headline} ask="Read the full message" />}
      </header>
      <NeedsYou needs={needs} lines={linesOf(roundup, "upToYou")} of={of} />
      <WhatHappened roundup={roundup} of={of} />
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
