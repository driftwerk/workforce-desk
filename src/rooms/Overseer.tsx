import { useId, useMemo, useState, type ReactNode } from "react";
import { hubOf, useChat } from "../chat/store";
import { splitKey } from "../chat/thread";
import { readUpdates, reportsOf } from "../crew/cadence";
import { useDesk } from "../hub/store";
import type {
  DirectivesOpen,
  AnswerOption,
  BriefGroup,
  DecisionLine,
  DeskExtras,
  FormQuestion,
  MentionedAway,
  MentionedItem,
  MentionedUpdate,
  NeedItem,
  SessionState,
  UpdateSession,
  NeedsYou,
  Roundup,
  WaitingItem,
  WorkRef,
} from "../hub/types";
import type { DeliveryKind } from "../chat/types";
import { openLink } from "../shell/links";
import { plainError } from "../ui/plainError";
import { NeedsRoundup } from "../needs/NeedsRoundup";
import { Brief } from "./Brief";
import { InRoundup, useInRoundup } from "./inRoundup";
import { RoundupBody, SaidList, type Need } from "./Said";
import { plainWords } from "./roundup";
import { Words } from "./Words";
import { Mentions, SessionNamed, useMentions } from "../mentions/Mentions";
import { ClosedLines } from "./Closed";
import { DirectivesCard, DirectivesOpenLine } from "../crew/Directives";
import { openAgentSettings } from "./AgentPanel";
import { useBossUpdates } from "./bossState";
import { useSettled, useSettledBy } from "./settled";
import { UNDO_LABEL, useUndo } from "./undo";
import { Answers, settledHere } from "./Answers";
import { settledAlready, useCards } from "./cards";
import { FormCard } from "../needs/FormCard";

// What the boss says in your chat with it, laid out as the agreed "Update"
// board has it, in Desk's own tokens and never boxed:
//
// 1. What happened, first: one line per session with its state's dot, and
//    what it's for and what it names (PRs, tickets) small and faint under.
// 2. What needs you, set apart by one inset amber rule: a small-caps label
//    with how long it has waited, the question in one bold line, what it
//    is about as a short list, "I'd say:", the recommended answer as the
//    one filled button, the others outlined, and Hold as plain text.
// 3. What I did: one line per decision, its time in a mono column, what it
//    did in the text colour and why in muted grey, the message it sent
//    behind "Message", and Undo. The times it chose to do nothing fold into
//    one line.
//
// A catch-up on your return follows a faint "you were away" line and says
// the same parts, opening with its headline and how much the boss handled
// itself, with what it set aside last.
//
// The hub is moving to saying each part apart (a decision's action, why
// and message; a question, its items and options). Until it does, each is
// read out of the words it sends now.

/** Whether the boss's message is shown from its extras in place of its
 *  markdown: an update, something it asks of you, or a decision of its
 *  own. */
export const overseerShown = (extras: DeskExtras | undefined): boolean =>
  !!extras && (!!extras.update || !!extras.away || !!extras.item || !!extras.decisions?.length || !!extras.directives || !!extras.needsList?.length);

/** Whether the boss's message is one of what the chat shows unboxed: an
 *  update, a decision, or something it asks of you (its own, or a
 *  session's question it gave you). Its cards go inline. */
export const overseerPost = (extras: DeskExtras | undefined, delivery: DeliveryKind | undefined): boolean =>
  overseerShown(extras) || delivery === "update" || delivery === "away" || delivery === "question";

/** What the boss's message shows in place of its markdown, from its
 *  extras; `content` stands in for anything they don't say. `message` is
 *  the post it is, where it has one (a directives card needs to know which
 *  is newest). */
export function OverseerBody({
  extras,
  content,
  message,
  boss,
  bossChat,
}: {
  extras: DeskExtras;
  content: string;
  message?: { id: string; at: string };
  /** The boss's name, as its roundup says it. */
  boss?: string;
  /** The key of the boss's conversation it is in, for one that runs as
   *  one: its roundups say how it reports. */
  bossChat?: string;
}) {
  if (extras.away) return <CatchUp away={extras.away} update={extras.update ?? {}} />;
  if (extras.directives) return <DirectivesCard boss={extras.directives.bossScope} message={message} />;
  if (extras.needsList?.length) return <NeedsRoundup content={content} ids={extras.needsList} />;
  if (extras.update) return <Update update={extras.update} open={extras.directivesOpen} at={message?.at} boss={boss} bossChat={bossChat} />;
  if (extras.item?.forYou) return <ForYouPost item={extras.item} content={content} />;
  if (extras.item) return <NeedsYouPost item={extras.item} content={content} />;
  if (extras.decisions?.length)
    return (
      <div className="msg-text overseer">
        <WhatIDid decisions={extras.decisions} labelled={false} />
      </div>
    );
  return null;
}

/** A session's question the boss gave you: set apart as what needs you,
 *  its ask in one bold line and the boss's why under it. Its answers
 *  follow, from its card. */
export function QuestionBody({ content }: { content: string }) {
  const [first = "", ...rest] = paragraphs(content);
  return (
    <div className="msg-text overseer">
      <section className="needs" aria-label="Needs you">
        <span className="sec-label">Needs you</span>
        <p className="needs-q">
          <Mentions text={first} />
        </p>
        {rest.map((p, i) => (
          <p key={i} className="muted">
            <Mentions text={p} />
          </p>
        ))}
      </section>
    </div>
  );
}

// ── Reading the parts out of the words ─────────────────────────────────────

const paragraphs = (text: string): string[] =>
  text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

/** `text`'s first sentence, and the rest. */
export function firstSentence(text: string): [string, string] {
  const t = text.trim();
  const m = t.match(/^([\s\S]+?[.?!])(?:\s+|$)([\s\S]*)$/);
  return m ? [m[1]!.trim(), m[2]!.trim()] : [t, ""];
}

/** Markdown's bold and the lead the hub puts first, gone. */
const unlead = (text: string): string =>
  text
    .trim()
    .replace(/^\*\*(Needs you\.|Still waiting on you:)\*\*\s*/, "")
    .replace(/^(Needs you\.|Still waiting on you:)\s*/, "")
    .replace(/\*\*/g, "");

const LIST = /^\s*(?:[-*•]|\d+[.)]|\(\d+\))\s+(.+)$/;

/** A question as the hub words it today: its first sentence the question,
 *  its listed lines (`- …`, `1. …`, `(1) …`) the items, and anything else
 *  said after. */
export function readNeed(text: string): { question: string; items: string[]; rest: string } {
  const lines = unlead(text).split("\n");
  const items: string[] = [];
  const prose: string[] = [];
  for (const l of lines) {
    const m = l.match(LIST);
    if (m) items.push(m[1]!.trim());
    else if (l.trim()) prose.push(l.trim());
  }
  const [question, rest] = firstSentence(prose.join(" "));
  return { question, items, rest };
}

/** A needs-you or still-waiting message, read: the hub's text, then what
 *  it holds up, the boss's recommendation, its notes, and (still waiting)
 *  how long it has waited. The prefixes are the hub's own words
 *  (`crates/hub/src/desk_crew/items.rs` `needs_you` and the restatements;
 *  `open_item.rs` `still_waiting`). */
export function readNeedsPost(content: string): {
  text: string;
  age: string | null;
  holdingUp: string | null;
  recommendation: string | null;
  notes: string[];
} {
  const [first = "", ...rest] = paragraphs(content);
  let text = unlead(first);
  let age: string | null = null;
  let holdingUp: string | null = null;
  // "Still waiting on you: {text} · {age} · {holding up}"
  if (/^(\*\*)?Still waiting on you:/.test(first.trim())) {
    const parts = text.split(" · ");
    if (parts.length > 1 && /^(just now|\d+ (min|h|days))$/.test(parts[1]!.trim())) {
      text = parts[0]!;
      age = parts[1]!.trim();
      holdingUp = parts.slice(2).join(" · ").trim() || null;
    }
  }
  let recommendation: string | null = null;
  const notes: string[] = [];
  for (const p of rest) {
    const held = p.match(/^Holding up:\s*([\s\S]+)$/);
    const said = p.match(/^I'd say:\s*([\s\S]+)$/);
    if (held) holdingUp = held[1]!.trim();
    else if (said) recommendation = said[1]!.trim();
    else notes.push(p);
  }
  return { text, age, holdingUp, recommendation, notes };
}

const sentence = (s: string): string => {
  const t = s.trim();
  if (!t) return t;
  const up = t[0]!.toUpperCase() + t.slice(1);
  return /[.?!…”"]$/.test(up) ? up : `${up}.`;
};

/** A quoted message long enough to be the one sent ("told it: “…”"). */
const QUOTED = /\s*[:—–-]?\s*[“"]([^”"]{60,})[”"]\s*\.?/;

/** The hub's words for choosing to do nothing: "let it wait", "let the
 *  deploy wait", "left it alone", "sent nothing". Only these, so an action
 *  that merely mentions waiting ("let it go ahead, then wait") is not
 *  folded away. */
const NOTHING = /^(let (it|them|this|that|(the )?[\w.-]+( [\w.-]+)?) wait|left (it|them|\S+) alone|sent nothing|did nothing|held off)\.?$/i;

/** A decision's parts: what it did (or, refused, what it didn't), why, the
 *  message it sent, whether it chose to do nothing, and whether Desk
 *  refused it. The hub's own fields when it gives them; read out of its
 *  line when it doesn't. A refusal's short line is only "Didn't do it.",
 *  so its line, which says what, is shown. */
export function decisionParts(line: DecisionLine): { action: string; why: string; message: string | null; leftAlone: boolean; refused: boolean } {
  const text = line.text.trim();
  const refused = line.kind === "refused";
  const quoted = line.message === undefined ? text.match(QUOTED) : null;
  const message = line.message ?? (quoted ? quoted[1]!.trim() : null);
  const stripped = quoted ? text.replace(QUOTED, " ").replace(/\s+/g, " ").trim() : text;
  const action = (refused ? "" : (line.action ?? "").trim()) || stripped || text;
  const leftAlone = line.kind ? line.kind === "left_alone" : NOTHING.test(action);
  return { action: sentence(action), why: sentence(line.why ?? ""), message, leftAlone, refused };
}

const clock = (iso?: string | null): string => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
};

// ── 1. What happened ──────────────────────────────────────────────────────

function Ref({ r }: { r: WorkRef }) {
  const here = useMentions().tickets.has(r.id);
  if (here || !r.url || !/^https?:\/\//i.test(r.url))
    return (
      <span className="ref">
        <Mentions text={r.id} />
      </span>
    );
  const url = r.url;
  return (
    <a
      className="ref"
      href={url}
      onClick={(e) => {
        e.preventDefault();
        openLink(url);
      }}
    >
      {r.id}
    </a>
  );
}

/** A session's state as its dot shows it. */
const LOOK: Partial<Record<SessionState, string>> = {
  starting: "working",
  working: "working",
  blocked: "blocked",
  asking: "blocked",
  interrupted: "blocked",
  done: "done",
};

function SessionLine({ s }: { s: UpdateSession }) {
  // Its own state alone: another session's event doesn't draw it again.
  const state = useDesk((d) => d.sessions[s.sessionId]?.state);
  const look = (state && LOOK[state]) || "idle";
  const [head, rest] = firstSentence(s.text);
  const purpose = s.purpose?.trim().replace(/\.$/, "");
  const refs = s.refs ?? [];
  return (
    <div className="upd-session">
      <p className="upd-line">
        <span className={`dot dot-${look}`} aria-hidden="true" />
        <strong>
          <SessionNamed id={s.sessionId} still>
            {s.name}
          </SessionNamed>
        </strong>{" "}
        <Mentions text={head} />
      </p>
      {rest && (
        <p className="upd-rest muted">
          <Mentions text={rest} />
        </p>
      )}
      {(purpose || refs.length > 0) && (
        <p className="upd-sub faint">
          {purpose && <Mentions text={purpose} />}
          {purpose && refs.length > 0 && " · "}
          {refs.map((r, i) => (
            <span key={`${r.kind}:${r.id}`}>
              {i > 0 && <span className="ref"> · </span>}
              <Ref r={r} />
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

/** "you were away 21:00 – 22:40", above a catch-up: centred, faint, mono. */
export function AwayDivider({ away }: { away: MentionedAway }) {
  const from = clock(away.since);
  const to = clock(away.until);
  if (!from || !to) return null;
  return (
    <div className="away-divider" role="separator">
      you were away {from} – {to}
    </div>
  );
}

/** What happened: its headline and how much the boss handled itself
 *  first (a catch-up), then a line per session and what it kept. */
function Head({ update, headline, handled }: { update: MentionedUpdate; headline?: string; handled?: string | null }) {
  const sessions = update.sessions ?? [];
  const kept = update.kept ?? [];
  if (!headline && !handled && !sessions.length && !kept.length) return null;
  return (
    <div className="upd-head">
      {headline && (
        <p className="upd-line">
          <Mentions text={headline} />
        </p>
      )}
      {handled && (
        <p className="muted">
          <Mentions text={handled} />
        </p>
      )}
      {sessions.map((s) => (
        <SessionLine key={s.sessionId} s={s} />
      ))}
      {kept.map((k, i) => (
        <p key={`kept-${i}`} className="upd-kept">
          <Mentions text={k} />
        </p>
      ))}
    </div>
  );
}

function CatchUp({ away, update }: { away: MentionedAway; update: MentionedUpdate }) {
  const parked = away.parked ?? [];
  const brief = update.brief?.length ? update.brief : null;
  return (
    <div className={`msg-text overseer${brief ? " is-brief" : ""}`}>
      <Head update={brief ? { kept: update.kept } : update} headline={away.headline} handled={away.handled} />
      {brief ? (
        <>
          <WaitingAll update={update} />
          <Brief groups={brief} />
          <ClosedLines lines={update.closed} />
          <More n={update.moreItems} />
        </>
      ) : (
        <>
          <WaitingAll update={update} />
          {(update.decisions ?? []).length > 0 && <WhatIDid decisions={update.decisions!} />}
          <ClosedLines lines={update.closed} />
        </>
      )}
      {parked.length > 0 && (
        <section className="did" aria-label="Set aside">
          <span className="sec-label">Set aside until you say</span>
          <ul className="did-list untimed">
            {parked.map((p) => (
              <Parked key={p.itemId} id={p.itemId} text={p.text} />
            ))}
          </ul>
        </section>
      )}
      {update.footer && <p className="faint small">{update.footer}</p>}
    </div>
  );
}

/** A parked item, by its words, with Drop. */
function Parked({ id, text }: { id: string; text: string }) {
  const { cards, connected } = useCards();
  const [state, setState] = useState<"open" | "busy" | "dropped">(settledHere.has(id) ? "dropped" : "open");
  const [problem, setProblem] = useState<string | null>(null);
  const dropped = () => {
    settledHere.set(id, "Dropped.");
    setState("dropped");
  };
  const drop = async () => {
    setState("busy");
    setProblem(null);
    try {
      await cards().dropItem(id);
      dropped();
    } catch (e) {
      if (settledAlready(e)) dropped();
      else {
        setProblem(plainError(e));
        setState("open");
      }
    }
  };
  return (
    <li className="dec-row">
      <span className="dec-text muted">
        <Mentions text={text} />
        {problem && (
          <span className="small state-blocked" role="alert">
            {" "}
            {problem}
          </span>
        )}
      </span>
      <span className="dec-tools">
        {state === "dropped" ? (
          <span className="faint small" role="status">
            Dropped.
          </span>
        ) : (
          <button type="button" className="link dec-msg" aria-label={`Drop: ${text}`} disabled={state === "busy" || !connected} onClick={() => void drop()}>
            Drop
          </button>
        )}
      </span>
    </li>
  );
}

/** "N more: ask “what else?”", when the brief left some out. */
function More({ n }: { n?: number }) {
  if (!n) return null;
  return <p className="faint small">{n === 1 ? "1 more" : `${n} more`}: ask “what else?”</p>;
}

/** What waits on you in `update`, each as its card with its answers, and
 *  whether it still does: as the update said, or as heard since. */
function useNeeds(update: MentionedUpdate): Need[] {
  const all = useMemo(() => waitingIn(update), [update]);
  const open = useSettled((s) =>
    all
      .filter((w) => !(s.by[w.id] ?? w.settledBy))
      .map((w) => w.id)
      .join("\u0000"),
  );
  const names = useDesk((d) =>
    all
      .map(({ sessionId }) => {
        const s = sessionId ? d.sessions[sessionId] : undefined;
        return s ? s.displayName || s.name : "";
      })
      .join("\u0000"),
  );
  return useMemo(() => {
    const still = new Set(open.split("\u0000"));
    const named = names.split("\u0000");
    return all.map(({ id, question, sessionId, card }, i) => ({ id, question, sessionId, session: named[i] || null, card, open: still.has(id) }));
  }, [all, open, names]);
}

/** How the boss of conversation `chat` reports, as its hub says, and the
 *  way to its settings; none until its hub answers. */
function HowItReports({ chat, boss }: { chat: string; boss?: string }) {
  const agent = splitKey(chat).agent;
  const hubId = hubOf(agent);
  const hub = useChat((s) => s.hubs.find((h) => h.id === hubId));
  const updates = useBossUpdates(chat, hub, agent.slice(hubId.length + 1), true);
  if (!updates) return null;
  return (
    <>
      <span>{reportsOf(readUpdates(updates.settings).cadence)}</span>
      <button type="button" className="btn btn-sm rnd-foot-change" onClick={() => openAgentSettings(agent)}>
        Change how {boss ?? "it"} reports
      </button>
    </>
  );
}

/** A roundup, as its card: what waits on you laid out in it with its
 *  answers. */
function RoundupUpdate({
  update,
  roundup,
  open,
  at,
  boss,
  bossChat,
}: {
  update: MentionedUpdate;
  roundup: Roundup;
  open?: DirectivesOpen;
  at?: string;
  boss?: string;
  bossChat?: string;
}) {
  const needs = useNeeds(update);
  return (
    <InRoundup.Provider value={true}>
      <div className="msg-text overseer is-said">
        <RoundupBody
          roundup={roundup}
          headline={update.headline}
          at={at}
          boss={boss}
          needs={needs}
          footer={bossChat && <HowItReports chat={bossChat} boss={boss} />}
        >
          <ClosedLines lines={update.closed} />
          {update.footer && <p className="faint small">{update.footer}</p>}
          {open && <DirectivesOpenLine open={open} />}
        </RoundupBody>
      </div>
    </InRoundup.Provider>
  );
}

function Update({ update, open, at, boss, bossChat }: { update: MentionedUpdate; open?: DirectivesOpen; at?: string; boss?: string; bossChat?: string }) {
  // A roundup (shape C), or each piece of work said as a teammate says it
  // (shape A), from a newer hub.
  if (update.roundup) return <RoundupUpdate update={update} roundup={update.roundup} open={open} at={at} boss={boss} bossChat={bossChat} />;
  if (update.said?.length)
    return (
      <div className="msg-text overseer is-said">
        <WaitingAll update={update} />
        <SaidList said={update.said} />
        <ClosedLines lines={update.closed} />
        {update.footer && <p className="faint small">{update.footer}</p>}
        {open && <DirectivesOpenLine open={open} />}
      </div>
    );
  if (update.brief?.length)
    return (
      <div className="msg-text overseer is-brief">
        {update.headline && (
          <p className="upd-line">
            <Mentions text={update.headline} />
          </p>
        )}
        <WaitingAll update={update} />
        <Brief groups={update.brief} />
        <ClosedLines lines={update.closed} />
        <More n={update.moreItems} />
        {update.footer && <p className="faint small">{update.footer}</p>}
        {open && <DirectivesOpenLine open={open} />}
      </div>
    );
  return (
    <div className="msg-text overseer">
      <Head update={update} />
      <WaitingAll update={update} />
      {(update.decisions ?? []).length > 0 && <WhatIDid decisions={update.decisions!} />}
      <ClosedLines lines={update.closed} />
      {update.footer && <p className="faint small">{update.footer}</p>}
      {open && <DirectivesOpenLine open={open} />}
    </div>
  );
}

// ── 2. What needs you ─────────────────────────────────────────────────────

/** Words of a question's card: a short lead with the rest behind it in a
 *  roundup, as they came anywhere else. */
function Told({ text, className, label }: { text: string; className?: string; label?: ReactNode }) {
  if (useInRoundup()) return <Words text={text} className={className} label={label} />;
  return (
    <p className={className}>
      {label}
      {label && " "}
      <Mentions text={text} />
    </p>
  );
}

function Items({ items }: { items: readonly NeedItem[] }) {
  const inRoundup = useInRoundup();
  if (!items.length) return null;
  return (
    <ol className="needs-items">
      {items.map((it, i) => {
        if (inRoundup)
          return (
            <li key={i}>
              <Words className="needs-lead" text={typeof it === "string" ? it : [it.text, it.detail].filter(Boolean).join("\n\n")} />
            </li>
          );
        const [lead, rest] = typeof it === "string" ? firstSentence(it) : [it.text, it.detail ?? ""];
        return (
          <li key={i}>
            <span className="needs-lead">
              <Mentions text={lead} />
            </span>
            {rest && (
              <>
                {" "}
                <Mentions text={rest} />
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Needs({
  id,
  age,
  question,
  items,
  rest,
  detail,
  recommendation,
  options,
  parked,
  notes,
  generalizes,
  told,
  questions,
}: {
  id: string;
  age?: string | null;
  question: string;
  items: readonly NeedItem[];
  rest?: string;
  /** The longer reason, where the hub gives one. */
  detail?: string | null;
  recommendation?: string | null;
  options: readonly AnswerOption[];
  parked?: boolean;
  generalizes?: string | null;
  told?: boolean;
  /** Faint lines last: what isn't held up, what it holds up, the boss's
   *  notes. */
  notes: readonly (string | null | undefined)[];
  /** A form's questions, answered together on this card in place of its
   *  answers. */
  questions?: readonly FormQuestion[];
}) {
  const inRoundup = useInRoundup();
  const waited = age && (age === "just now" ? "just now" : `waiting ${age}`);
  return (
    <section className="needs" aria-label={inRoundup ? plainWords(question) : "Needs you"}>
      {inRoundup ? (
        <>
          <Words className="needs-q" text={question} />
          {waited && <span className="faint small">{sentence(waited).replace(/\.$/, "")}</span>}
        </>
      ) : (
        <>
          <span className="sec-label">Needs you{waited ? ` · ${waited}` : ""}</span>
          <p className="needs-q">
            <Mentions text={question} />
          </p>
        </>
      )}
      <Items items={items} />
      {rest && <Told className="muted" text={rest} />}
      {inRoundup && detail && <Words className="muted" text={detail} />}
      {recommendation && <Told className="muted" label={<span className="needs-rec">I'd say:</span>} text={recommendation} />}
      {questions?.length ? (
        <DmForm id={id} questions={questions} parked={parked} />
      ) : (
        <Answers
          id={id}
          label={inRoundup ? plainWords(question) : question}
          options={options}
          recommendation={recommendation}
          parked={parked}
          generalizes={generalizes}
          told={told}
        />
      )}
      {notes
        .filter((n): n is string => !!n?.trim())
        .map((n, i) => (
          <Told key={i} className="faint small" text={n} />
        ))}
    </section>
  );
}

/** A form in the chat, answered on the hub keeping its card; one set
 *  aside, dropped there too. A form never generalizes: its questions carry
 *  their own answers. */
function DmForm({ id, questions, parked }: { id: string; questions: readonly FormQuestion[]; parked?: boolean }) {
  const { cards, connected } = useCards();
  return <FormCard id={id} questions={questions} connected={connected} send={(given) => cards().answerForm(id, given)} drop={parked ? () => cards().dropItem(id) : undefined} />;
}

/** What still waits on you in `update`, once each: as the hub lays it out
 *  when it does, else read out of its words. */
function waitingIn(update: MentionedUpdate): { id: string; question: string; sessionId?: string | null; settledBy?: NeedsYou["settledBy"]; card: ReactNode }[] {
  const laid = new Map((update.needsYou ?? []).map((n) => [n.itemId, n]));
  const waiting = new Map((update.waiting ?? []).map((w) => [w.itemId, w]));
  return [...new Set([...waiting.keys(), ...laid.keys()])].map((id) => {
    const n = laid.get(id);
    const w = waiting.get(id);
    if (n) return { id, question: n.question, sessionId: n.sessionId, settledBy: n.settledBy, card: <Laid key={id} n={n} holdingUp={w?.holdingUp} /> };
    return { id, question: w!.question?.trim() || readNeed(w!.text).question, card: <Waiting key={id} w={w!} /> };
  });
}

function WaitingAll({ update }: { update: MentionedUpdate }) {
  return <>{waitingIn(update).map((w) => w.card)}</>;
}

/** Something waiting on you, as the hub laid it out; one faint line once
 *  it is settled. */
function Laid({ n, holdingUp }: { n: NeedsYou; holdingUp?: string | null }) {
  const by = useSettledBy(n.itemId, n.settledBy);
  const question = useInRoundup() ? plainWords(n.question) : n.question;
  if (by)
    return (
      <p className="faint small brief-settled-need">
        ✓ {question.replace(/[.?]+$/, "")} — {by === "you" ? "settled by you" : "settled in the session"}
      </p>
    );
  return (
    <Needs
      id={n.itemId}
      age={n.age}
      question={n.question}
      detail={n.detail}
      items={n.items}
      recommendation={n.recommendation}
      options={n.options}
      generalizes={n.generalizes}
      told
      notes={[n.notBlocking, holdingUp]}
    />
  );
}

/** Something still waiting on you, as an update lists it. */
function Waiting({ w }: { w: WaitingItem }) {
  const read = readNeed(w.text);
  return (
    <Needs
      id={w.itemId}
      age={w.age}
      question={w.question?.trim() || read.question}
      items={w.items ?? read.items}
      rest={w.question ? undefined : read.rest}
      recommendation={w.recommendation}
      options={w.options ?? []}
      notes={[w.notBlocking, w.holdingUp]}
    />
  );
}

/** Something only you can do, in a message of its own: one line, as a
 *  brief says it, with Done. */
function ForYouPost({ item, content }: { item: MentionedItem; content: string }) {
  const [first, rest] = firstSentence(unlead(content));
  const action = item.question?.trim() || first;
  const group: BriefGroup = {
    sessionId: null,
    label: "For you",
    items: [{ id: item.itemId, kind: "forYou", action, why: null, detail: item.detail ?? (item.question ? null : rest || null), undo: null, settledBy: null }],
    leftAlone: 0,
  };
  return (
    <div className="msg-text overseer is-brief">
      <Brief groups={[group]} />
    </div>
  );
}

/** What ends a form's listing its hub cut short: how many more questions
 *  Desk shows. */
const MORE_IN_DESK = /^…and (\d+) more questions? in Desk$/;

/** Whether `p` is a form's `questions` in words, one to a line, as its
 *  hub lists them where no form is drawn: all of them, or the first that
 *  fit and how many more Desk shows. */
export const listsForm = (p: string, questions: readonly FormQuestion[]): boolean => {
  const lines = p.split("\n").map((l) => l.trim());
  const more = Number(MORE_IN_DESK.exec(lines.at(-1) ?? "")?.[1] ?? 0);
  const listed = more ? lines.slice(0, -1) : lines;
  return lines.length > 0 && listed.length + more === questions.length && listed.every((l, i) => l.startsWith(`${i + 1}. ${questions[i]!.question}`));
};

/** A needs-you or still-waiting message of its own; a form's questions
 *  drawn on it, never also read out of its words. */
function NeedsYouPost({ item, content }: { item: MentionedItem; content: string }) {
  const post = readNeedsPost(content);
  const read = readNeed(post.text);
  const form = !!item.questions?.length;
  return (
    <div className="msg-text overseer">
      <Needs
        id={item.itemId}
        age={post.age}
        question={item.question?.trim() || read.question}
        items={item.items ?? (form ? [] : read.items)}
        rest={item.question || form ? undefined : read.rest}
        questions={item.questions}
        recommendation={item.recommendation || post.recommendation}
        options={item.options ?? []}
        parked={item.parked}
        generalizes={item.generalizes}
        notes={[item.notBlocking, post.holdingUp, ...post.notes.filter((p) => !item.questions || !listsForm(p, item.questions))]}
      />
    </div>
  );
}

// ── 3. What I did ─────────────────────────────────────────────────────────

/** The boss's decisions, one line each; the times it did nothing folded
 *  into one line that opens on a click. `labelled`: under "What I did",
 *  as an update says them. */
function WhatIDid({ decisions, labelled = true }: { decisions: readonly DecisionLine[]; labelled?: boolean }) {
  const [open, setOpen] = useState(false);
  const parts = decisions.map((d) => ({ line: d, ...decisionParts(d) }));
  const acted = parts.filter((p) => !p.leftAlone);
  const alone = parts.filter((p) => p.leftAlone);
  const timed = decisions.some((d) => !!clock(d.at));
  // Why, when every one of them was for the same reason.
  const whys = new Set(alone.map((p) => p.why.toLowerCase()));
  const one = whys.size === 1 ? alone[0]!.why : "";
  const since = one ? `, since ${one[0]!.toLowerCase()}${one.slice(1).replace(/\.$/, "")}` : "";
  return (
    <section className="did" aria-label="What I did">
      {labelled && <span className="sec-label">What I did</span>}
      <ul className={`did-list${timed ? "" : " untimed"}`}>
        {acted.map((p) => (
          <DecisionRow key={p.line.id} {...p} timed={timed} />
        ))}
        {alone.length > 0 && (
          <li className="dec-row">
            {timed && <span className="dec-time" />}
            <button type="button" className="link dec-fold" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              {open ? "− " : "+ "}
              {alone.length} {alone.length === 1 ? "time" : "times"} I left it alone{open ? "" : since}
            </button>
          </li>
        )}
        {open && alone.map((p) => <DecisionRow key={p.line.id} {...p} timed={timed} />)}
      </ul>
    </section>
  );
}

function DecisionRow({ line, action, why, message, refused, timed }: { line: DecisionLine; action: string; why: string; message: string | null; refused: boolean; timed: boolean }) {
  const { undone, isUndone, fixed, busy, problem, undo, connected } = useUndo(line.id, !!line.undone);
  const [shown, setShown] = useState(false);
  const panel = useId();
  const what = action.replace(/\.$/, "");
  return (
    <li className="dec-row">
      {timed && <span className="dec-time">{clock(line.at)}</span>}
      <span className="dec-text">
        <span className={`dec-action${isUndone ? " dec-undone" : ""}${refused ? " state-blocked" : ""}`}>
          <Mentions text={action} />
        </span>
        {why && (
          <span className="muted">
            {" "}
            <Mentions text={why} />
          </span>
        )}
        {isUndone && (
          <span className="faint small" role="status">
            {" "}
            {undone ? `Undone: ${undone}.` : "Undone."}
          </span>
        )}
        {problem && (
          <span className="small state-blocked" role="alert">
            {" "}
            {problem}
          </span>
        )}
      </span>
      <span className="dec-tools">
        {message && (
          <button type="button" className="link dec-msg" aria-expanded={shown} aria-controls={panel} aria-label={`The message: ${what}`} onClick={() => setShown((s) => !s)}>
            Message
          </button>
        )}
        {!isUndone && line.undo && !fixed && (
          <button
            type="button"
            className="link dec-undo"
            aria-label={`${UNDO_LABEL[line.undo]}: ${what}`}
            disabled={busy || !connected}
            onClick={() => void undo()}
          >
            {UNDO_LABEL[line.undo]}
          </button>
        )}
      </span>
      {shown && message && (
        <p className="dec-message" id={panel}>
          <Mentions text={message} />
        </p>
      )}
    </li>
  );
}
