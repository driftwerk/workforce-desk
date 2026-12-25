import { RichHostProvider, RichMarkdown, type RichHost } from "@workforce/rich";
import { memo, useCallback, useId, useMemo, useState, type ReactNode } from "react";
import { carriesCard } from "../chat/cards";
import { splitKey } from "../chat/thread";
import type { Agent, ChatMessage } from "../chat/types";
import { workingNotesOf, type WorkingNotes } from "../crew/cadence";
import { BossWorkLists } from "../floor/BossWork";
import { useMinute } from "../floor/RightNow";
import { clock } from "../floor/time";
import { bossOf } from "../hub/client";
import type { HubRef } from "../hub/net";
import { useDesk } from "../hub/store";
import type { BossStanding, BossUpdates } from "../hub/types";
import { UUID } from "../shell/hubLinks";
import { ImageBudget } from "../shell/RemoteImage";
import { plainError } from "../ui/plainError";
import { firstLine } from "../unread/notices";
import { readBossState, resumable, useBossWork } from "./bossState";
import { overseerShown } from "./Overseer";
import { OpenSession } from "./Said";

/** Under the DM's header: working or what it waits on, in a quiet line; or
 *  paused, why and what ends it, with Resume where Resume lifts it. */
export function BossBanner({ chatKey, hub, agent, name, standing }: { chatKey: string; hub: HubRef; agent: string; name: string; standing: BossStanding }) {
  const [resuming, setResuming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!standing.paused)
    return (
      <p className="boss-banner small" role="status" aria-label={`Where ${name} is`}>
        <span className={standing.doing === "running" ? "dot dot-working" : "dot"} aria-hidden="true" />
        <span className="muted">{standing.said}</span>
      </p>
    );
  const resume = () => {
    setResuming(true);
    setProblem(null);
    bossOf(hub, agent, splitKey(chatKey).boss?.scope)
      .resume()
      .then(({ lifted, stays }) => {
        if (stays.length) setProblem(stays[0]!);
        else if (!lifted.length) setProblem(`${name} isn’t paused any more.`);
        return readBossState(chatKey, hub, agent);
      })
      .catch((e: unknown) => setProblem(plainError(e)))
      .finally(() => setResuming(false));
  };
  return (
    <div className="breaker-banner boss-banner" role="status" aria-label={`${name} is paused`}>
      <span className="dot dot-blocked" aria-hidden="true" />
      <span className="breaker-text">
        {standing.said}
        {problem && (
          <span className="small state-blocked breaker-why" role="alert">
            {problem}
          </span>
        )}
      </span>
      {resumable(standing) && (
        <span className="breaker-buttons">
          <button type="button" className="btn btn-blocked" disabled={resuming} onClick={resume}>
            {resuming ? "Resuming…" : "Resume"}
          </button>
        </span>
      )}
    </div>
  );
}

/** Above a group's boss conversation, folded: the boss's work list and
 *  watches over that group, as the Floor shows a boss's, read while
 *  `shown`. */
export function BossConversationWork({ chatKey, hub, boss, shown }: { chatKey: string; hub: HubRef; boss: Agent; shown: boolean }) {
  const { state, work } = useBossWork(chatKey, hub, boss.id, shown);
  const now = useMinute();
  const open = state?.conversations.reduce((n, c) => n + c.openWork, 0) ?? 0;
  return (
    <details className="boss-conversation-work">
      <summary className="small">{`${boss.name}’s work here${open > 0 ? ` · ${open} open` : ""}`}</summary>
      <BossWorkLists work={work} open={open} boss={boss} now={now} />
    </details>
  );
}

/** `summary` (in `head`), opening to `text` in markdown (in `body`),
 *  which is rendered only once it is open. */
function Fold({ className, head, body, summary, text }: { className: string; head?: string; body: string; summary: (open: boolean) => ReactNode; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className={className} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className={head}>{summary(open)}</summary>
      {open && (
        <div className={`${body} rich`}>
          <ImageBudget>
            <RichMarkdown text={text} />
          </ImageBudget>
        </div>
      )}
    </details>
  );
}

/** The turns of a boss's conversation in `messages` that told you
 *  something. */
export const turnsTold = (messages: readonly ChatMessage[]): ReadonlySet<string> =>
  new Set(messages.flatMap((m) => (m.told && m.turn ? [m.turn] : [])));

/** Whether `m` is a working note of a turn that told you something
 *  (`told`): folded away under what it told. */
export const foldsAway = (m: ChatMessage, told: ReadonlySet<string>): boolean => !!m.note && !!m.turn && told.has(m.turn);

/** Whether `notes`, your working-notes setting (null: all), keeps `m`, a
 *  row of a boss's conversation (`conversation`), from sight: a working
 *  note or notice row its hub weighed below what you see, or a note still
 *  being said (`live`) before its weight is known, while they're off.
 *  Anything the hub didn't weigh shows, as does a note folded under what
 *  its turn told you (`told`) and one that carries a card. */
export const notesHidden =
  (notes: WorkingNotes | null, conversation: boolean, told: ReadonlySet<string>, live: (m: ChatMessage) => boolean) =>
  (m: ChatMessage): boolean => {
    if (!notes || notes === "all" || (!m.note && !noticeRow(m, conversation)) || foldsAway(m, told) || carriesCard(m)) return false;
    if (m.weight) return notes === "off" || m.weight === "routine";
    return notes === "off" && !!m.note && live(m);
  };

/** The rows of `messages` `hidden` keeps from sight, in runs of them side
 *  by side, but for the runs `opened`: every such row's id, and the first
 *  of each run with how many it holds and what opens it. A run is opened
 *  by the row shown before it ("" at the start), or by any of its own, so
 *  it stays open as its notes come, go and are kept under another id, and
 *  as earlier rows load before it. */
export const notesAway = (
  messages: readonly ChatMessage[],
  hidden: (m: ChatMessage) => boolean,
  opened: ReadonlySet<string>,
): { away: ReadonlySet<string>; runs: ReadonlyMap<string, { count: number; opens: readonly string[] }> } => {
  const runs = messages
    .reduce<{ opens: string[]; ids: string[] }[]>((acc, m, i) => {
      const before = messages[i - 1];
      if (!hidden(m)) return acc;
      const last = acc.at(-1);
      if (before && last?.ids.at(-1) === before.id) {
        last.ids.push(m.id);
        last.opens.push(idOf(m));
      } else acc.push({ opens: [before ? idOf(before) : "", idOf(m)], ids: [m.id] });
      return acc;
    }, [])
    .filter((r) => !r.opens.some((k) => opened.has(k)));
  return {
    away: new Set(runs.flatMap((r) => r.ids)),
    runs: new Map(runs.map((r) => [r.ids[0]!, { count: r.ids.length, opens: r.opens }])),
  };
};

/** What a row is known by from being said to being kept: your own by the
 *  id Desk sent it under, the boss's by what it says. */
const idOf = (m: ChatMessage): string => m.clientId ?? (m.role === "user" ? m.id : `${m.role}\u0000${m.content.trim()}`);

/** How the rows of a boss's conversation `chat` (`conversation`: while it
 *  runs as one) show under your working-notes setting in `updates`, in its
 *  DM and in each of its threads and work channels alike: the runs it hides
 *  but for those opened here and rows it `keeps` in sight, the way to open
 *  one, and what each row is shown with. A row not yet kept by the hub is
 *  `live`. */
export function useWorkingNotes(
  rows: readonly ChatMessage[],
  {
    chat,
    conversation,
    updates,
    live,
    keeps = () => false,
  }: {
    chat: string;
    conversation: boolean;
    updates: BossUpdates | null | undefined;
    live: (m: ChatMessage) => boolean;
    keeps?: (m: ChatMessage) => boolean;
  },
) {
  // The runs opened here, by what opens them: never a change to the setting.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const open = useCallback((opens: readonly string[]) => setOpened((o) => new Set([...o, ...opens])), []);
  const told = useMemo(() => turnsTold(rows), [rows]);
  const hidden = notesHidden(workingNotesOf(updates), conversation, told, live);
  const { away, runs } = notesAway(rows, (m) => !keeps(m) && hidden(m), opened);
  const shownWith = (m: ChatMessage) => ({ conversation, bossChat: conversation ? chat : undefined, folded: foldsAway(m, told) });
  return { away, runs, open, shownWith };
}

/** In place of a run of working notes your setting hides, at its first
 *  (`run`; nothing at the rest): how many, and the way to see them here. */
export function HiddenNotes({ run, onShow }: { run: { count: number; opens: readonly string[] } | undefined; onShow: (opens: readonly string[]) => void }) {
  const id = useId();
  if (!run) return null;
  return (
    <div className="dm-notes-hidden small">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M4 6h16M4 12h10M4 18h6" />
      </svg>
      <span>
        <span id={id}>
          {run.count} working {run.count === 1 ? "note" : "notes"}
        </span>{" "}
        ·{" "}
        <button type="button" className="link dm-notes-show" aria-describedby={id} onClick={() => onShow(run.opens)}>
          {run.count === 1 ? "Show it" : "Show them"}
        </button>
      </span>
    </div>
  );
}

/** A boss's working note beside what its turn told you: one muted line,
 *  opening to all of it. */
export function WorkingNote({ text, host }: { text: string; host: RichHost }) {
  return (
    <RichHostProvider host={host}>
      <Fold className="msg-note-fold" head="msg-text" body="msg-text" summary={(open) => (open ? "Show less" : firstLine(text))} text={text} />
    </RichHostProvider>
  );
}

/** How each kind of notice a boss's conversation is given shows in its
 *  DM: what it is, and its dot. A kind Desk doesn't know shows as a plain
 *  notice. */
const NOTICE_KINDS: Readonly<Record<string, { label: string; dot: string }>> = {
  turn_end: { label: "Finished", dot: "ev-done" },
  asked: { label: "Asks", dot: "ev-blocked" },
  request: { label: "Request", dot: "ev-blocked" },
  failed: { label: "Failed", dot: "ev-failed" },
  delivery: { label: "Delivered", dot: "ev-manager" },
  person_elsewhere: { label: "You wrote elsewhere", dot: "ev-you" },
  watch_end: { label: "Watch ended", dot: "ev-done" },
  limit: { label: "Plan limit", dot: "ev-blocked" },
  handed: { label: "Handed over", dot: "ev-manager" },
  preference: { label: "Preference", dot: "ev-manager" },
  due: { label: "Due", dot: "ev-manager" },
  quiet: { label: "Gone quiet", dot: "ev-quiet" },
  plan: { label: "Desk plan", dot: "ev-manager" },
};

/** Whether `m` shows as a notice row: a notice its conversation was given,
 *  or, in a boss's conversation (`conversation`), any plain notice. */
export const noticeRow = (m: ChatMessage, conversation: boolean): boolean =>
  !!m.notice || (conversation && m.delivery === "notice" && !overseerShown(m.desk));

const WHOLE_REPLY = /^Whole reply: [\d,]+ characters/m;
const SESSION_OF = new RegExp(`\\(session (${UUID})\\)`, "i");

/** The session whose whole reply `text`, a turn's notice, says is kept
 *  beside it; null when it says none is. */
export const wholeReplyOf = (text: string): string | null =>
  WHOLE_REPLY.test(text) ? (SESSION_OF.exec(text)?.[1]?.toLowerCase() ?? null) : null;

/** A notice in the conversation: one compact row, its kind and first
 *  line, opening to all it says, which is rendered only once it is open;
 *  a turn's whole reply kept beside it opens its session, when it's here. */
export const NoticeRow = memo(function NoticeRow({ message }: { message: ChatMessage }) {
  const kind = message.notice ? NOTICE_KINDS[message.notice] : undefined;
  const text = message.content.trim();
  const head = firstLine(text);
  const whole = wholeReplyOf(text);
  const opens = useDesk((s) => !!whole && !!s.sessions[whole]);
  const label = kind && <span className="dm-notice-kind">{kind.label} · </span>;
  return (
    <div className="ev dm-notice" data-message-id={message.id}>
      <time className="ev-time" dateTime={message.at}>
        {clock(message.at)}
      </time>
      <span className={`ev-dot ${kind?.dot ?? "ev-manager"}`} aria-hidden="true" />
      {text === head ? (
        <span className="ev-text">
          {label}
          {head}
        </span>
      ) : (
        <Fold
          className="ev-text"
          body="dm-notice-more"
          summary={(open) => (
            <>
              {label}
              {open ? "Show less" : head}
            </>
          )}
          text={text}
        />
      )}
      {opens && whole && <OpenSession link={{ sessionId: whole, name: "Whole reply" }} short />}
    </div>
  );
});
