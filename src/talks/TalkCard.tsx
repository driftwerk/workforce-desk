import { useEffect, useRef, useState } from "react";
import { syncChoices, useSyncHubs } from "../board/syncStore";
import { useChat } from "../chat/store";
import { clock } from "../floor/time";
import { useUi } from "../shell/ui";
import { Mark } from "../ui/Mark";
import { Menu, type MenuEntry } from "../ui/Menu";
import { plainError } from "../ui/plainError";
import type { ChatMessage, HubAccount } from "../chat/types";
import type { Choice, TalkMessage } from "./api";
import { decideTalk, forgetWhy, keyDialogHere, openTalk, resumeTalk, stopTalk, type TalkRef } from "./store";
import { useTalk } from "./useTalk";
import { activity, answered, KEY_REFUSED_AGAIN, notOffered, resumable, settled, speakerName, STATE_CHIP, tooOld, wantsKey, TOLD_NOT_TO_SHARE, type Names, type NotTaken } from "./words";
import "../styles/talks.css";

/** How many of a talk's latest messages its card shows. */
export const RECENT = 3;

/** How long each "Allow for this pair ▾" choice lets the pair talk; null:
 *  from now on. */
const PAIR_FOR: { label: string; days: number | null }[] = [
  { label: "From now on", days: null },
  { label: "For a day", days: 1 },
  { label: "For a week", days: 7 },
  { label: "For a month", days: 30 },
];

/** When an OK for `days` from `now` runs until. */
export const untilIn = (days: number, now = Date.now()): string => new Date(now + days * 86_400_000).toISOString();

/** The two agents of a talk, as their marks. */
export function PairMarks({ names, size = "xs" }: { names: Names; size?: "xs" | "sm" }) {
  return (
    <span className="talk-pair" aria-hidden="true">
      <Mark name={names.agent} size={size} />
      <svg width="18" height="10" viewBox="0 0 18 10" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M1 3h14l-3-2M17 7H3l3 2" />
      </svg>
      <Mark name={names.peer} size={size} />
    </span>
  );
}

/** What a talk is doing, on one still line: its words change in place, and
 *  its dot pulses while the talk runs. */
export function TalkActivity({ words, live, className = "", announce = false }: { words: string; live: boolean; className?: string; announce?: boolean }) {
  return (
    <div className={`talk-activity small ${className}`} role={announce ? "status" : undefined}>
      <span className={`status-dot ${live ? "tone-working status-dot-live" : "tone-idle"}`} aria-hidden="true" />
      <span key={words} className="talk-activity-words">
        {words}
      </span>
    </div>
  );
}

/** Its title: who talks with whom, and where. */
export const pairTitle = (n: Names): string => `${n.agent} ↔ ${n.peer} @ ${n.hub}`;

/** A request to talk: what for, what is shared and what isn't, and your
 *  answer. Allowing for the pair can be for a while only. A hub Desk can't
 *  reach offers only No, and says why; so does a talk kept on a hub too old
 *  to hold it to what the card says. Another hub that takes no talk with
 *  that agent says why too, above your choices. */
function AskCard({
  talkRef,
  names,
  purpose,
  shares,
  hub,
  reachable,
  notTaken,
  held,
  keeper,
  onAnswered,
}: {
  talkRef: TalkRef;
  names: Names;
  purpose: string;
  shares: string[];
  /** The linked hub's id there. */
  hub: string;
  reachable: boolean;
  notTaken: NotTaken | null;
  held: boolean | null;
  keeper: HubAccount | undefined;
  onAnswered: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pairAt, setPairAt] = useState<{ x: number; y: number } | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [refusedHere, setRefusedHere] = useState(false);
  const [adding, setAdding] = useState(false);
  const KeyDialog = keyDialogHere();
  const paired = useChat((s) => s.hubs);
  const links = useSyncHubs((s) => s.hubs);
  const choice = KeyDialog && keeper?.local && wantsKey(notTaken) ? syncChoices(paired, links).find((c) => c.id === hub) : undefined;
  const allows = !!held && reachable;
  const why = allows && notTaken ? notOffered(notTaken, names, keeper?.label ?? "") : null;
  const { hubId, id } = talkRef;
  useEffect(() => forgetWhy({ hubId, id }, true), [hubId, id]);
  const decide = async (choice: Choice, until?: string) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      if (await decideTalk(talkRef, choice, until)) onAnswered();
      else setRefusedHere(true);
    } catch (e) {
      setProblem(plainError(e));
    }
    setBusy(false);
  };
  const forPair: MenuEntry[] = PAIR_FOR.map(({ label, days }) => ({
    kind: "item",
    label,
    disabled: busy,
    onSelect: () => void decide("pair", days === null ? undefined : untilIn(days)),
  }));
  return (
    <section className="dm-action approval-card talk-ask" role="group" aria-label={`${names.agent} asks to talk to ${names.peer}`}>
      <div className="talk-ask-top">
        <span className="status-chip tone-signal">Needs your OK</span>
        <span className="small faint">agent to agent · straight between your workspaces, not over Slack</span>
      </div>
      <div className="talk-ask-who">
        <PairMarks names={names} size="sm" />
        <div className="talk-ask-what">
          <b className="talk-ask-title">
            {names.agent} wants to talk to {names.peer} on {names.hub}
          </b>
          <span className="small muted">{purpose}</span>
        </div>
      </div>
      <div className="talk-shares">
        <div className="talk-share">
          <span className="sec-label">What {names.agent} will share</span>
          <ul>
            {(shares.length ? shares : ["Only what it writes in this conversation"]).map((s) => (
              <li key={s} className="talk-share-yes">
                {s}
              </li>
            ))}
          </ul>
        </div>
        {held && (
          <div className="talk-share">
            <span className="sec-label">What it’s told not to share</span>
            <ul>
              {TOLD_NOT_TO_SHARE.map((s) => (
                <li key={s} className="talk-share-no muted">
                  {s}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="talk-ask-notes small">
        {held && (
          <>
            <p className="muted">
              On {names.hub}, {names.peer} can use the services that workspace has connected for you, but only as an ordinary member would, never as an administrator.
            </p>
            <p className="talk-ask-changes">It can make changes in those services as you, such as commenting on a ticket or merging code, and they may tell other people.</p>
            <p className="muted">
              The only person it can message directly is you, on Slack. It can’t do anything there that needs your OK, or start work that carries on afterwards. Its replies may use your profile there and what it remembers about you.
            </p>
            <p className="muted">
              It can’t see or do anything on this computer. Keys and passwords Desk recognises are taken out of what {names.agent} sends. You can read along, step in or stop it at any time. Once you stop it nothing more is sent, but what {names.peer} is already doing there may still finish.
            </p>
          </>
        )}
        {held === false && <p className="state-blocked">{tooOld(keeper, names)}</p>}
        {held === null && <p className="muted">You can allow this once Desk has reached the workspace that keeps it.</p>}
        {held && !reachable && (
          <p className="state-blocked">
            Desk isn’t paired with {names.hub}, so {names.agent} can’t reach {names.peer} there. Pair it in Settings › Workspaces to allow this.
          </p>
        )}
        {why && !refusedHere && <p className="state-blocked">{why}</p>}
        <div role="alert" className="talk-ask-why state-blocked">
          {why && refusedHere && <p>{why}</p>}
          {problem && <p>{problem}</p>}
        </div>
      </div>
      {allows && <p className="small muted talk-ask-pair">“Allow for this pair” means from now on, on any subject, without asking you again. The arrow beside it lets you choose how long.</p>}
      <span className="dm-action-buttons talk-ask-buttons">
        {allows && (
          <>
            <button type="button" className="btn btn-approve" aria-disabled={busy} onClick={() => void decide("once")}>
              Allow once
            </button>
            <span className="talk-split">
              <button type="button" className="btn" aria-disabled={busy} onClick={() => void decide("pair")}>
                Allow for this pair
              </button>
              <button
                ref={more}
                type="button"
                className="btn talk-split-more"
                aria-label="Choose how long to allow this pair"
                aria-haspopup="menu"
                aria-expanded={!!pairAt}
                aria-disabled={busy}
                onClick={() => {
                  const r = more.current?.getBoundingClientRect();
                  setPairAt({ x: r?.left ?? 0, y: r?.bottom ?? 0 });
                }}
              >
                ▾
              </button>
            </span>
            {pairAt && <Menu label="Allow for this pair" at={pairAt} entries={forPair} onClose={() => setPairAt(null)} />}
          </>
        )}
        <button type="button" className="btn btn-ghost" aria-disabled={busy} onClick={() => void decide("no")}>
          No
        </button>
        {allows && choice && (
          <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setAdding(true)}>
            Add a key for {names.hub}…
          </button>
        )}
        <button type="button" className="link small talk-ask-where" onClick={() => useUi.getState().openSettings("agents")}>
          Allowed pairs live in Settings › Agents
        </button>
      </span>
      {adding && KeyDialog && choice && (
        <KeyDialog
          choice={choice}
          again={notTaken?.reason === KEY_REFUSED_AGAIN}
          pasted={notTaken?.reason === KEY_REFUSED_AGAIN}
          word="key"
          why={`${names.agent} reaches ${names.peer} with it, and so do boards that sync through ${choice.name}. ${choice.name} calls it a token. Once it’s kept, allow the conversation again.`}
          onKept={() => forgetWhy(talkRef)}
          onClose={() => setAdding(false)}
        />
      )}
    </section>
  );
}

/** One of a card's latest messages, on one line; an empty slot keeps its
 *  room, so a message arriving never grows the card. */
function RecentLine({ message, names }: { message: TalkMessage | undefined; names: Names }) {
  return (
    <li className={`talk-recent-line small${message?.speaker === "person" ? " talk-you" : ""}`}>
      {message && (
        <>
          <b className={`talk-who talk-who-${message.speaker}`}>{speakerName(message.speaker, names)}</b>
          <span className="talk-recent-text">{message.text}</span>
        </>
      )}
    </li>
  );
}

/** A talk once answered, as a fold-out card: who, what about, its state,
 *  its latest messages, what it is doing, Open full view and Stop (or Let
 *  them carry on, once you stopped it, on a hub that holds it to its
 *  limits). One that can't change any more
 *  starts folded. */
function ThreadCard({ talkRef }: { talkRef: TalkRef }) {
  const { talk, messages, count, last, names, held } = useTalk(talkRef);
  const [open, setOpen] = useState(() => !talk || !settled(talk.state));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!talk || !names) return null;
  const chip = STATE_CHIP[talk.state];
  const words = activity(talk, last, names);
  const act = async (go: (r: TalkRef) => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    await go(talkRef).catch((e: unknown) => setProblem(plainError(e)));
    setBusy(false);
  };
  const latest = (messages ?? []).slice(-RECENT);
  const recent = Array.from({ length: RECENT }, (_, i) => latest[i]);
  return (
    <section className="talk-card" aria-label={`${names.agent} and ${names.peer}’s conversation`}>
      <div className="talk-card-head">
        <PairMarks names={names} />
        <div className="talk-card-title">
          <b>{pairTitle(names)}</b>
          <span className="small faint">
            {talk.purpose} · {count} message{count === 1 ? "" : "s"}
          </span>
        </div>
        <span className={`status-chip tone-${chip.tone}`}>{chip.label}</span>
        <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Fold" : "Show"}
        </button>
      </div>
      {open ? (
        <div className="talk-card-body">
          <ol className="talk-recent" aria-label="Latest messages">
            {recent.map((m, i) => (
              <RecentLine key={m ? m.seq : `empty-${i}`} message={m} names={names} />
            ))}
          </ol>
          <TalkActivity words={words} live={talk.state === "open"} />
          <div className="talk-card-actions">
            <button type="button" className="btn btn-sm" onClick={() => openTalk(talkRef)}>
              Open full view
            </button>
            {talk.state === "open" && (
              <button type="button" className="btn btn-sm" aria-disabled={busy} onClick={() => void act(stopTalk)}>
                Stop
              </button>
            )}
            {held && resumable(talk) && (
              <button type="button" className="btn btn-sm" aria-disabled={busy} onClick={() => void act(resumeTalk)}>
                Let them carry on
              </button>
            )}
            {problem && (
              <span className="small state-blocked" role="alert">
                {problem}
              </span>
            )}
          </div>
        </div>
      ) : (
        <TalkActivity words={words} live={talk.state === "open"} className="talk-card-folded" />
      )}
    </section>
  );
}

/** The card of talk `talkRef` in the chat: a request waiting on you (A), the
 *  line it folds to once answered, and the conversation itself as a
 *  fold-out (B) unless your settings keep talks out of the chat. `said` is
 *  what its row says, shown until the talk is read. Answered here, focus
 *  moves to the line that says how. */
export function TalkCard({ talkRef, said }: { talkRef: TalkRef; said: string }) {
  const { talk, names, inChat, reachable, notTaken, held, keeper } = useTalk(talkRef);
  const line = useRef<HTMLParagraphElement>(null);
  const [answeredHere, setAnsweredHere] = useState(false);
  useEffect(() => {
    if (answeredHere) line.current?.focus();
  }, [answeredHere]);
  if (!talk || !names) return <p className="msg-text muted talk-said">{said}</p>;
  if (talk.state === "asking")
    return <AskCard talkRef={talkRef} names={names} purpose={talk.purpose} shares={talk.shares} hub={talk.hub} reachable={reachable} notTaken={notTaken} held={held} keeper={keeper} onAnswered={() => setAnsweredHere(true)} />;
  const told = talk.state === "declined" || talk.state === "lapsed" || answeredHere || !inChat;
  return (
    <div className="talk-row-card">
      {told && (
        <p ref={line} tabIndex={-1} role="status" className="dm-action approval-folded small talk-answered">
          {talk.state !== "declined" && talk.state !== "lapsed" && (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="state-done">
              <path d="M3 8.5l3.2 3L13 5" />
            </svg>
          )}
          <span className="talk-answered-text">{answered(talk, names)}</span>
          {!inChat && talk.state !== "declined" && talk.state !== "lapsed" && (
            <button type="button" className="link small" onClick={() => openTalk(talkRef)}>
              Open the conversation
            </button>
          )}
        </p>
      )}
      {inChat && talk.state !== "declined" && talk.state !== "lapsed" && <ThreadCard talkRef={talkRef} />}
    </div>
  );
}

/** A later row about a talk whose card is above: one quiet line, what it
 *  is doing now, opening it in full. */
export function TalkLine({ talkRef, at }: { talkRef: TalkRef; at: string }) {
  const { talk, last, names } = useTalk(talkRef);
  return (
    <div className="ev dm-notice talk-line">
      <time className="ev-time" dateTime={at}>
        {clock(at)}
      </time>
      <span className="ev-dot ev-manager" aria-hidden="true" />
      <span className="ev-text">
        {talk && names ? (
          <>
            <span className="dm-notice-kind">{pairTitle(names)} · </span>
            {activity(talk, last, names)}{" "}
            <button type="button" className="link small" onClick={() => openTalk(talkRef)}>
              Open
            </button>
          </>
        ) : (
          "A conversation between agents"
        )}
      </span>
    </div>
  );
}

/** Row `message` of a conversation on hub `hubId`, which carries `talk`:
 *  its card, or a line about it when an earlier row has the card. */
export function TalkRow({ message, talk, hubId, again }: { message: ChatMessage; talk: string; hubId: string; again: boolean }) {
  const talkRef = { hubId, id: talk };
  return (
    <div className="talk-row" data-message-id={message.id}>
      {again ? <TalkLine talkRef={talkRef} at={message.at} /> : <TalkCard talkRef={talkRef} said={message.content} />}
    </div>
  );
}
