import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { thinkingLine } from "../../../src/chat/thinking";
import { useApprovals } from "../approvals";
import { NO_MESSAGES, useChats } from "../chat";
import { FetchLanguages } from "../FetchLanguages";
import { FetchVoice } from "../FetchVoice";
import { lacksWords, maybeSentToHear, onlyEnglishAhead, onlyEnglishWords, useHearing } from "../hearing";
import { Icon, type IconName } from "../icons";
import { keyOf, partsOf } from "../keys";
import { useLive } from "../live";
import { carryOnTalk, interruptTalk, openSettings, type TalkListening, type TalkEnd, type TalkPause, type TalkView } from "../native";
import { push, show } from "../nav";
import { isTheirs, type Outgoing } from "../outbox";
import { PlaceTrouble } from "../Place";
import { isReached, isWorkspace, nameOf, placeOf, usePlaces, type Place } from "../places";
import { setOf, useSpeech } from "../speech";
import { runningIn, useSpoken } from "../spoken";
import { asks, callOff, dropAttempt, end, hold, isOnlySentUntold, leave, listen, mute, seen, standOf, start, startTold, talkInstead, toChat, useAgentName, useStand, useTalking, waitsForThem, type Refusal, type Stand } from "../talking";
import { DIDNT_END, endWords, isForSettings, lackWords, microphoneMeans, microphoneWords, PAUSES, refusalWords, roomiest, spokenUp, standWords } from "../talkWords";
import { Bar, Button, IconButton, Mark, useStepRead } from "../ui";
import { Unsent } from "../Unsent";
import { useMaker } from "../voices";
import { sentWords } from "../voiceWords";
import { Card as NeedCard } from "./Needs";

const EVERYONE = "Desk hears everyone nearby for now, not only you.";

const toSettings = (): void => void openSettings().catch((e: unknown) => console.warn("the iPhone’s Settings didn’t open:", e));

/** What the person says aloud with one agent, or why they can't yet. */
export function Talking({ at }: { at: string }) {
  const { place: id } = partsOf(at);
  const place = usePlaces().find((p) => p.id === id) ?? placeOf(id);
  const name = useAgentName(at);
  const running = useSpoken(runningIn);
  const last = useSpoken((s) => s.view);
  const attempt = useTalking((s) => s.attempt);
  const step = attempt?.key === at ? attempt.step : null;
  const isOver = last?.phase === "ended" && keyOf(last.place, last.agent) === at;
  const shows = step && step.type !== "begins" ? step.type : step || running === at ? "talk" : running ? "elsewhere" : isOver ? "ended" : "rests";
  const placeName = place ? nameOf(place) : "its computer";
  useStepRead(shows);
  const body = () => {
    switch (shows) {
      case "talk": {
        const view = running === at ? last : null;
        return <Conversation at={at} name={name} place={place} view={view} hears={last} isAsked={running !== null} />;
      }
      case "elsewhere":
        return <Elsewhere at={at} name={name} other={running!} />;
      case "ended":
        return <Ended at={at} name={name} place={place} placeName={placeName} view={last!} />;
      case "refused":
        return step?.type === "refused" && <Refused at={at} name={name} place={place} placeName={placeName} why={step.why} />;
      case "fetch":
        return <Fetch at={at} />;
      default:
        return <Explain at={at} />;
    }
  };
  return (
    <main className="screen talking">
      <Bar
        title={shows === "talk" ? `Talking with ${name}` : `Talk with ${name}`}
        note={place && placeName}
        onBack={leave}
        leaves={shows === "talk" ? "Back, and keep talking" : undefined}
        action={<IconButton icon="settings" label={`How ${name} sounds`} onPress={() => push({ page: "sounds", at })} />}
      />
      {body()}
    </main>
  );
}

/** Something the person is told before they can talk, or after, and what they
 *  can do about it. */
function Notice({ title, text, children, foot }: { title: string; text: string; children?: ReactNode; foot: ReactNode }) {
  return (
    <>
      <div className="talk-told">
        <h2>{title}</h2>
        {text && <p className="muted lead">{text}</p>}
        {children}
      </div>
      <footer className="talk-does">{foot}</footer>
    </>
  );
}

/** Where the microphone is while a conversation goes on, whoever it is with. */
function Microphone() {
  const isRunning = useSpoken(runningIn) !== null;
  const last = useSpoken((s) => s.view);
  return isRunning && <p className="muted">{microphoneWords(last, true)}</p>;
}

const ToChat = ({ at }: { at: string }) => <Button onPress={() => toChat(at)}>Open the chat</Button>;

function Fetch({ at }: { at: string }) {
  const speech = useSpeech((s) => s.speech);
  const isHere = setOf(speech, "talk")?.step.type === "ready";
  return (
    <>
      <FetchVoice />
      {isHere && <Explain at={at} />}
    </>
  );
}

/** What the microphone is for, once, before the iPhone asks for it; and that
 *  OpenAI hears a learner, once too. */
function Explain({ at }: { at: string }) {
  const { place, id } = partsOf(at);
  const its = usePlaces().find((p) => p.id === place);
  const maker = useMaker(its, id);
  const hearing = useHearing(its, id);
  const learns = hearing !== null && hearing.learning !== null;
  const speech = useSpeech((s) => s.speech);
  const lacks = hearing && lacksWords(speech, hearing);
  const isOnlySent = learns && isOnlySentUntold(at);
  const name = useAgentName(at);
  return (
    <Notice
      title={isOnlySent ? `OpenAI ${hearing.isSent ? "hears" : "may hear"} what you say` : "Desk listens until you end it"}
      text={`${learns ? maybeSentToHear(name, hearing) : "What you say is turned into words on this iPhone, and only the words are sent."}${isOnlySent ? "" : " Your iPhone asks for the microphone the first time."}`}
      foot={
        <Button kind="main" onPress={() => startTold(at, learns)}>
          Start talking
        </Button>
      }
    >
      {lacks && <p className="muted">{lacks}</p>}
      {maker && <p className="muted">{sentWords(maker.name, `${name}’s`)}</p>}
      <p className="muted">{EVERYONE}</p>
    </Notice>
  );
}

function Elsewhere({ at, name, other }: { at: string; name: string; other: string }) {
  const who = useAgentName(other);
  return (
    <Notice
      title={`You’re talking with ${who}`}
      text="You can talk with one agent at a time."
      foot={
        <>
          <Button kind="main" onPress={() => talkInstead(at)}>
            End that, and talk with {name}
          </Button>
          <Button onPress={leave}>Keep talking with {who}</Button>
        </>
      }
    >
      <Microphone />
    </Notice>
  );
}

function Refused({ at, name, place, placeName, why }: { at: string; name: string; place: Place | undefined; placeName: string; why: Refusal }) {
  const { title, text } = refusalWords(why, name, placeName, !!place && isWorkspace(place));
  const isUnreached = why === "unreached" && !!place;
  const isBack = isUnreached && isReached(place);
  const mayGo = why !== "readOnly" && why !== "gone" && why !== "another";
  return (
    <Notice
      title={isBack ? `${placeName} is back` : title}
      text={text}
      foot={
        <>
          {why === "another" && (
            <Button kind="main" onPress={() => talkInstead(at)}>
              End that, and talk with {name}
            </Button>
          )}
          {mayGo && (!isUnreached || isBack) && (
            <Button kind="main" onPress={() => start(at, true)}>
              {isBack ? "Start talking" : "Try again"}
            </Button>
          )}
          {why === "gone" ? (
            <Button
              onPress={() => {
                dropAttempt();
                push({ page: "agents" });
              }}
            >
              Choose an agent
            </Button>
          ) : (
            <ToChat at={at} />
          )}
        </>
      }
    >
      <Microphone />
      {isUnreached && !isBack && <PlaceTrouble place={place} />}
    </Notice>
  );
}

function Ended({ at, name, place, placeName, view }: { at: string; name: string; place: Place | undefined; placeName: string; view: TalkView }) {
  const why = view.why as TalkEnd;
  const { title, text } = endWords(why, name, placeName);
  useEffect(seen, [view]);
  return (
    <>
      <Notice
        title={title}
        text={text}
        foot={
          place ? (
            <>
              <Button kind="main" onPress={() => start(at, true)}>
                Talk again
              </Button>
              {why === "noVoice" && <Button onPress={() => push({ page: "voice" })}>Voice settings</Button>}
              <ToChat at={at} />
            </>
          ) : (
            <Button onPress={leave}>Close</Button>
          )
        }
      >
        {place && <Left at={at} place={place} />}
      </Notice>
      <p className="heard" role="status">
        {spokenUp("ended", view, name, placeName)}
      </p>
    </>
  );
}

/** What the person said that didn't get there, or may not have. */
const useLeft = (at: string): Outgoing[] => {
  const { place, id: agent } = partsOf(at);
  return useChats((s) => s.outboxes[place] ?? NO_MESSAGES).filter((m) => m.agent === agent && isTheirs(m));
};

function Left({ at, place }: { at: string; place: Place }) {
  const left = useLeft(at);
  return left.length > 0 ? (
    <section className="talk-left" aria-label="Didn’t get there">
      <Unsent place={place} box={left} quiet />
    </section>
  ) : null;
}

interface Going {
  at: string;
  name: string;
  /** None until the native side tells of it. */
  view: TalkView | null;
  /** What was heard last, which may be of the one before: that has the
   *  microphone until it is over. */
  hears: TalkView | null;
  /** The native side was asked for one that isn't over. */
  isAsked: boolean;
}

function Conversation({ at, name, place, view, hears, isAsked }: Going & { place: Place | undefined }) {
  const approvals = useApprovals(view);
  const has = standOf(view, approvals.isAnswered);
  const { stand, didntEnd } = useStand(view, approvals.isAnswered);
  const placeName = place ? nameOf(place) : "its computer";
  // Until it's known to end they can still mute it, and what they hold is kept.
  const goes = has !== "starting" && has !== "ending" && has !== "paused";
  const isLeft = useLeft(at).length > 0;
  const asksThem = waitsForThem(view, approvals.isAnswered);
  return (
    <>
      <div className="talk-body" data-full={isLeft || asksThem || undefined} data-asks={asksThem || undefined}>
        <Stage name={name} view={view} hears={hears} stand={stand} isAsked={isAsked} asksThem={asksThem} />
        {stand === "paused" && <Paused at={at} view={view!} />}
        {view && place && <Asks view={view} approvals={approvals} place={place} name={name} />}
        <div className="talk-said">
          {stand === "speaking" && !asksThem && <Cut name={name} view={view} />}
          {view?.connection === "lost" && stand !== "ending" && <p className="strip">Can’t reach {placeName} just now. Desk keeps trying.</p>}
          {view?.lacks && stand !== "ending" && <p className="muted note">{lackWords(view.lacks, name)}</p>}
          {view?.onlyEnglish && stand !== "ending" && <OnlyEnglish at={at} place={place} why={view.onlyEnglish} asksThem={asksThem} />}
          <Words name={name} view={view} isMadeOut={stand === "makingOut"} isAsking={!!view?.asks.some((a) => a.what === "approval") && !approvals.isAnswered} />
          {view?.notice && view.notice !== view.saying && <p className="muted note">{view.notice}</p>}
        </div>
        {place && <Left at={at} place={place} />}
      </div>
      <footer className="talk-foot">
        {didntEnd && (
          <p className="problem" role="status">
            {DIDNT_END}
          </p>
        )}
        {goes && <How view={view!} />}
        <Controls at={at} view={view} name={name} goes={goes} stand={stand} />
      </footer>
      <p className="heard" role="status">
        {spokenUp(stand, hears, name, placeName)}
      </p>
      <OnlyEnglishTold at={at} place={place} view={view} stand={stand} />
    </>
  );
}

/** The stands in which nobody is listened to, nor Desk speaks. */
const QUIET: ReadonlySet<Stand> = new Set<Stand>(["starting", "muted", "paused", "resting"]);

/** Has VoiceOver say once that only English is understood, as soon as the
 *  microphone can't take that for the person's words. */
function OnlyEnglishTold({ at, place, view, stand }: { at: string; place: Place | undefined; view: TalkView | null; stand: Stand }) {
  const hearing = useHearing(place, partsOf(at).id);
  const speech = useSpeech((s) => s.speech);
  const isHere = setOf(speech, "languages")?.step.type === "ready";
  const words = view?.onlyEnglish ? onlyEnglishWords(view.onlyEnglish, hearing, isHere).words : stand === "starting" ? onlyEnglishAhead(speech, hearing) : null;
  const may = QUIET.has(stand) && !view?.saying && (stand !== "starting" || view?.microphone !== "on");
  const [said, say] = useState<string | null>(null);
  useEffect(() => {
    if (!words) say(null);
    else if (may) say(words);
  }, [words, may]);
  return (
    <p className="heard" role="status">
      {said}
    </p>
  );
}

/** That only English is understood, though the agent is to be heard in more,
 *  and what the person can do about it, once nothing else waits for them. */
function OnlyEnglish({ at, place, why, asksThem }: { at: string; place: Place | undefined; why: NonNullable<TalkView["onlyEnglish"]>; asksThem: boolean }) {
  const hearing = useHearing(place, partsOf(at).id);
  const isHere = setOf(useSpeech((s) => s.speech), "languages")?.step.type === "ready";
  const { words, fetches } = onlyEnglishWords(why, hearing, isHere);
  return (
    <>
      <p className="muted note">{words}</p>
      {fetches && !asksThem && <FetchLanguages />}
    </>
  );
}

const BARS = [16, 39, 59, 66, 51, 19, 52, 81, 86, 64, 22, 54, 82, 84, 61, 24, 43, 62, 61, 44, 22];

/** Who the person talks with and what goes on, at a glance. */
function Stage({ name, view, hears, stand, isAsked, asksThem }: Omit<Going, "at"> & { stand: Stand; asksThem: boolean }) {
  // What they answer holds still while these lines change.
  const room = asksThem && view ? roomiest(view, name) : null;
  const doing = stand === "thinking" && view?.doing ? thinkingLine(view.doing) : null;
  return (
    <div className="talk-stage" data-stand={stand}>
      <Mark name={name} large />
      <span className="talk-bars" aria-hidden="true">
        {BARS.map((height, i) => (
          <i key={i} style={{ height: `${height}%`, animationDelay: `${-((i * 7) % 11) / 8}s` }} />
        ))}
      </span>
      <span className="talk-stand" data-room={room?.stands[0]} data-or={room?.stands[1]}>
        <span>{doing ? `${name} is ${doing}` : standWords(stand, view, name)}</span>
      </span>
      <span className="talk-microphone muted" data-room={room?.microphone}>
        <span>{microphoneMeans(hears, stand, isAsked)}</span>
      </span>
    </div>
  );
}

const cut = (): void => asks(interruptTalk());

/** Stops what Desk says, and what it is doing. */
function Cut({ name, view }: { name: string; view: TalkView | null }) {
  const isByTap = view?.interrupts === "byTap" || view?.microphone !== "on";
  return (
    <button type="button" className="talk-cut" data-tap={isByTap || undefined} aria-label={`${standWords("speaking", view, name)}. Stop it, and what it’s doing.`} onClick={cut}>
      {isByTap ? "Tap to stop" : "Talk over it, or tap to stop it"}
    </button>
  );
}

/** Why it is paused, and what brings it back. */
function Paused({ at, view }: { at: string; view: TalkView }) {
  const why = view.why as TalkPause;
  return (
    <div className="talk-told">
      <p className="muted">{PAUSES[why]?.text}</p>
      {view.needsTap && (
        <Button kind="main" onPress={() => asks(carryOnTalk())}>
          Tap to carry on talking
        </Button>
      )}
      {isForSettings(why) && (
        <Button kind={view.needsTap ? "plain" : "main"} onPress={toSettings}>
          Open Settings
        </Button>
      )}
      {why === "notAllowed" && <Button onPress={() => talkInstead(at)}>Try again</Button>}
    </div>
  );
}

interface Spoken {
  heard: string | null;
  /** The last that Desk said since the person was heard, though it's over. */
  said: string | null;
}

/** What Desk says now or said last, and what it heard before that. */
function Words({ name, view, isMadeOut, isAsking }: { name: string; view: TalkView | null; isMadeOut: boolean; isAsking: boolean }) {
  const [was, setWas] = useState<Spoken>({ heard: null, said: null });
  const heard = view?.heard?.text ?? null;
  const said = view?.saying ?? (heard === was.heard ? was.said : null);
  useEffect(() => setWas((was) => (was.heard === heard && was.said === said ? was : { heard, said })), [heard, said]);
  const early = !!view?.heard && !view.heard.isFinal;
  const you = heard && !isAsking && (
    <>
      <span className="muted">You: </span>
      {heard}
      {early && !isMadeOut && "…"}
    </>
  );
  if (!said && !you) return null;
  return (
    <div className="talk-words">
      {said ? (
        <>
          <p className="talk-now" data-over={!view?.saying || undefined} data-long={said.length > 140 || undefined}>
            <span className="heard">{name}: </span>
            {said}
          </p>
          {you && <p className="talk-before">{you}</p>}
        </>
      ) : (
        <p className="talk-now" data-over={early || undefined} data-long={(heard?.length ?? 0) > 140 || undefined}>
          {you}
        </p>
      )}
    </div>
  );
}

/** What the agent waits for, answered here by a tap where this phone may. */
function Asks({ view: { asks }, approvals, place, name }: { view: TalkView; approvals: ReturnType<typeof useApprovals>; place: Place; name: string }) {
  const isFresh = useLive((s) => s.fresh[place.id]?.needs === "read");
  const { cards, isAnswered, isRead } = approvals;
  const isUnlisted = cards.length === 0 && !isAnswered && isRead;
  return (
    <>
      {!isWorkspace(place) && cards.map((w) => <NeedCard key={w.key} waiting={w} computer={place} now={isFresh} alone />)}
      {asks.map(({ what, words }) =>
        what === "signIn" ? (
          <Ask key={what + words} tag="Sign in" title={`${name} needs you to sign in`} words={words}>
            <p className="muted">Do that in Desk on your computer.</p>
          </Ask>
        ) : (
          isUnlisted && (
            <Ask key={what + words} tag="Approval" title={`${name} needs your approval`} words={words}>
              {isWorkspace(place) ? <p className="muted">Answer it in Desk on your computer.</p> : <Button onPress={() => show("needs")}>See what needs you</Button>}
            </Ask>
          )
        ),
      )}
    </>
  );
}

const Ask = ({ tag, title, words, children }: { tag: string; title: string; words: string; children: ReactNode }) => (
  <section className="card talk-ask" aria-label={tag}>
    <span className="tag" data-tone="blocked">
      {tag}
    </span>
    <b>{title}</b>
    {words && <p>{words}</p>}
    {children}
  </section>
);

/** Whom Desk hears, and the other way of being heard. */
function How({ view: { listens, microphone } }: { view: TalkView }) {
  const other: TalkListening = listens === "held" ? "open" : "held";
  return (
    <div className="talk-how">
      {microphone === "on" && <p className="muted">{listens === "held" ? "While you press, Desk hears everyone nearby." : EVERYONE}</p>}
      <button type="button" className="link" onClick={() => listen(other)}>
        {listens === "held" ? "Listen all the time" : "Hold to talk instead"}
      </button>
    </div>
  );
}

/** Each has its place whatever goes on: a tap may already be on its way. */
function Controls({ at, view, name, goes, stand }: { at: string; view: TalkView | null; name: string; goes: boolean; stand: Stand }) {
  const isMuted = view?.microphone === "muted";
  return (
    <div className="talk-controls">
      <Control icon="chat" label="Chat" onPress={() => toChat(at)} />
      {view?.listens === "held" && !isMuted ? <Hold isHeld={view.isHeld} disabled={!goes || view.microphone !== "on"} /> : <Mute isMuted={isMuted} disabled={!goes} />}
      <Control icon="stop" label="Stop" means={`Stop ${name}, and what it’s doing`} disabled={stand !== "speaking"} onPress={cut} />
      <Control icon="close" label="End" kind="end" disabled={stand === "ending"} onPress={view ? end : callOff} />
    </div>
  );
}

const Control = ({ icon, label, means, kind, disabled = false, onPress }: { icon: IconName; label: string; means?: string; kind?: "end"; disabled?: boolean; onPress: () => void }) => (
  <button type="button" className="talk-control" data-kind={kind} aria-label={means} disabled={disabled} onClick={onPress}>
    <span>
      <Icon name={icon} />
    </span>
    {label}
  </button>
);

const Mute = ({ isMuted, disabled }: { isMuted: boolean; disabled: boolean }) => (
  <button type="button" className="talk-control big" data-muted={isMuted || undefined} disabled={disabled} onClick={() => mute(!isMuted)}>
    <span>
      <Icon name={isMuted ? "muted" : "voice"} size={36} />
    </span>
    {isMuted ? "Unmute" : "Mute"}
  </button>
);

/** A press shorter than this leaves it on, until the next: VoiceOver, and who
 *  can't hold, only tap. */
const TAPS_MS = 300;

/** The button the person holds to talk, or taps to begin and taps again to
 *  send. It shows what the native side has, and lets go whatever takes the
 *  finger, or the page, away. What was said is sent only when they let go
 *  themselves. */
function Hold({ isHeld, disabled }: { isHeld: boolean; disabled: boolean }) {
  const isOn = useRef(false);
  const finger = useRef<{ id: number; since: number } | null>(null);
  const touched = useRef(-Infinity);
  const [isTapped, setIsTapped] = useState(false);
  const [letGo] = useState(() => (sends = false): void => {
    finger.current = null;
    setIsTapped(false);
    if (!isOn.current) return;
    isOn.current = false;
    hold(false, !sends);
  });
  const press = (): void => {
    // The native side may have let go by itself.
    if (isOn.current && isHeld) return letGo(true);
    setIsTapped(false);
    isOn.current = true;
    hold(true);
  };
  const lifts = (e: PointerEvent): void => {
    if (e.pointerId !== finger.current?.id) return;
    const isTap = performance.now() - finger.current.since < TAPS_MS;
    touched.current = performance.now();
    if (!isTap) return letGo(true);
    finger.current = null;
    setIsTapped(true);
  };
  const loses = (e: PointerEvent): void => {
    if (e.pointerId === finger.current?.id) letGo();
  };
  useEffect(() => {
    if (disabled) letGo();
  }, [disabled, letGo]);
  useEffect(() => {
    const drop = (): void => letGo();
    const hides = (): void => void (document.visibilityState === "hidden" && drop());
    document.addEventListener("visibilitychange", hides);
    window.addEventListener("pagehide", drop);
    window.addEventListener("blur", drop);
    return () => {
      document.removeEventListener("visibilitychange", hides);
      window.removeEventListener("pagehide", drop);
      window.removeEventListener("blur", drop);
      drop();
    };
  }, [letGo]);
  const label = !isHeld ? "Hold to talk" : isTapped ? "Tap to send" : "Let go to send";
  return (
    <button
      type="button"
      className="talk-control big hold"
      data-held={isHeld || undefined}
      disabled={disabled}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0 || finger.current) return;
        touched.current = performance.now();
        press();
        if (!isOn.current) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        finger.current = { id: e.pointerId, since: performance.now() };
      }}
      onPointerUp={lifts}
      onPointerCancel={loses}
      onLostPointerCapture={loses}
      // A press that comes with no touch: a keyboard's, or VoiceOver's.
      onClick={(e) => {
        if (e.detail !== 0 || performance.now() - touched.current < TAPS_MS) return;
        press();
        setIsTapped(isOn.current);
      }}
    >
      <span>
        <Icon name="voice" size={36} />
      </span>
      {label}
    </button>
  );
}
