import { create } from "zustand";
import { agentOn } from "./agents";
import { CantTalk, choose, endTalking, FOLLOWS_AGAIN_MS, followingTalk, startTalking, useChats } from "./chat";
import { isLearntWith } from "./hearing";
import { partsOf } from "./keys";
import { useLive } from "./live";
import { holdToTalk, listenAs, muteTalk, type TalkListening, type TalkEnd, type TalkPause, type TalkView } from "./native";
import { back, show, showTalk, useNav } from "./nav";
import { isWorkspace, placeOf, type Place } from "./places";
import { setOf, useSpeech } from "./speech";
import { runningIn, useSpoken } from "./spoken";
import { sleep } from "./turns";
import { troubleWith, workspaceTrouble } from "./words";

const ENDS: Record<TalkEnd, true> = {
  asked: true,
  idle: true,
  tooHot: true,
  lost: true,
  refusesPhone: true,
  mayNotHear: true,
  updateDesk: true,
  tooOld: true,
  removed: true,
  noVoice: true,
  failed: true,
};

export const isEnd = (why: TalkEnd | TalkPause | null): why is TalkEnd => why !== null && why in ENDS;

/** How a spoken conversation stands, for the person: one thing at a time, the
 *  microphone apart. `ending`, it takes in nothing more, though Desk may still
 *  say why it ends; `resting`, it waits for them to press, and `asking`, for
 *  their answer. A phase this page doesn't know is `unknown`. */
export type Stand = "starting" | "listening" | "hearing" | "resting" | "thinking" | "asking" | "speaking" | "muted" | "paused" | "ending" | "ended" | "unknown";

const PHASES: ReadonlySet<string> = new Set<TalkView["phase"]>(["starting", "listening", "thinking", "speaking", "paused", "ended"]);

/** Whether the agent waits for the person, whose approvals `isAnswered` says
 *  are given. */
export const waitsForThem = (view: TalkView | null, isAnswered: boolean): boolean => !!view?.asks.some((a) => a.what !== "approval" || !isAnswered);

/** How `view` stands, whose approvals `isAnswered` says are given; none is of
 *  one that has only been asked for. While the person holds to talk, they are
 *  heard whatever the agent does. */
export const standOf = (view: TalkView | null, isAnswered = false): Stand => {
  if (!view) return "starting";
  if (!PHASES.has(view.phase)) return "unknown";
  const { phase, why, microphone, listens, isHeld, hears } = view;
  if (phase === "ended") return "ended";
  if (isEnd(why)) return "ending";
  const heard = hears ? "hearing" : "listening";
  if (phase === "thinking" && isHeld) return heard;
  if (phase === "thinking" && waitsForThem(view, isAnswered)) return "asking";
  if (phase !== "listening") return phase;
  if (microphone === "muted") return "muted";
  if (microphone === "off") return "starting";
  if (listens === "held" && !isHeld) return "resting";
  return heard;
};

/** How `view` stands since the person may have asked to end it, and whether
 *  they are told that it didn't. */
export const useStand = (view: TalkView | null, isAnswered = false): { stand: Stand; didntEnd: boolean } => {
  const ending = useTalking((s) => s.ending);
  const stand = ending === "asked" ? "ending" : standOf(view, isAnswered);
  return { stand, didntEnd: ending === "late" && stand !== "ending" };
};

/** Why nothing began. */
export type Refusal = "unreached" | "notConnected" | "another" | "readOnly" | "gone" | "notOver" | "noSound" | "failed";

/** Where beginning to talk stands: it is under way, waits for the person to
 *  have the voice fetched or to know what the microphone is for and where what
 *  they say goes, or can't. */
export type Step = { type: "begins" } | { type: "fetch" } | { type: "explain" } | { type: "refused"; why: Refusal };

interface Talking {
  /** What the person asked for that hasn't come to a conversation. */
  attempt: { key: string; step: Step } | null;
  /** The person is still to be told how the last conversation ended. */
  isUntold: boolean;
  /** They asked to end one that goes on: a moment ago, or so long that they
   *  are told it didn't. */
  ending: "asked" | "late" | null;
  /** How the person wants to be listened to. */
  listens: TalkListening;
}

const LISTENS = "talk-listens";
/** Kept once the microphone has been on: the person knows what it's for. */
const KNOWN = "talk-known";
/** Kept once the person was told that OpenAI hears what they say while they
 *  learn a language. */
const KNOWN_SENT = "talk-openai-known";
/** Kept while the person is still to be told of an end, over a reload. */
const UNTOLD = "talk-untold";
/** How long the last conversation is given to close. */
const CLOSES_MS = 8_000;
const AGAIN_MS = 400;
/** How long ending may take. */
const ENDS_MS = 5_000;

export const useTalking = create<Talking>(() => ({ attempt: null, isUntold: localStorage.getItem(UNTOLD) !== null, ending: null, listens: localStorage.getItem(LISTENS) === "held" ? "held" : "open" }));

const steps = (key: string, step: Step): void => useTalking.setState({ attempt: { key, step } });

const running = (): string | null => runningIn(useSpoken.getState());

/** Resolves to whether `is` comes to hold of the spoken conversation in time. */
const comesTo = (is: () => boolean, within: number): Promise<boolean> =>
  new Promise((resolve) => {
    const settles = (came: boolean): void => {
      clearTimeout(timer);
      stop();
      resolve(came);
    };
    const timer = setTimeout(() => settles(is()), within);
    const stop = useSpoken.subscribe(() => is() && settles(true));
    if (is()) settles(true);
  });

/** Whether something the person can see to keeps the phone from `place`. */
const isKeptFrom = (place: Place): boolean => (isWorkspace(place) ? workspaceTrouble(place.state) : troubleWith(place)) !== null;

const isKnown = (): boolean => localStorage.getItem(KNOWN) !== null;

/** Whether the person is still to be told that what they say to the agent at
 *  `key` goes to OpenAI. */
const isSentUntold = (key: string): boolean => {
  const { place, id } = partsOf(key);
  return localStorage.getItem(KNOWN_SENT) === null && isLearntWith(placeOf(place), id);
};

/** Whether that is all that the person is still to be told. */
export const isOnlySentUntold = (key: string): boolean => isKnown() && isSentUntold(key);

/** What keeps the person from talking with the agent at `key`, as far as the
 *  page knows. */
const hindrance = (key: string): Refusal | null => {
  const { place: id, id: agent } = partsOf(key);
  const place = placeOf(id);
  if (!place) return "gone";
  const { reach } = agentOn(useLive.getState().desks[id], agent);
  if (reach === "gone" || reach === "readOnly") return reach;
  return isKeptFrom(place) ? "unreached" : null;
};

/** The refusals by their codes. */
const REFUSED: Readonly<Record<CantTalk["code"], Refusal>> = { another: "another", notConnected: "notConnected", notOver: "notOver", noSound: "noSound", noSuch: "gone" };

const refusalOf = (e: unknown): Refusal => (e instanceof CantTalk && REFUSED[e.code]) || "failed";

/** Has the native side do `what`, in the order it is asked for: nothing waits
 *  for an answer, which may never come. */
export const asks = (what: Promise<void>): void => void what.catch((e: unknown) => console.warn("the spoken conversation didn’t take it:", e));

/** One go at beginning to talk, which the person may call off. */
interface Go {
  isCalledOff: boolean;
}

const opens = async (key: string, go: Go): Promise<Step | null> => {
  const until = Date.now() + CLOSES_MS;
  for (;;) {
    try {
      const missing = await startTalking(key, useTalking.getState().listens, () => go.isCalledOff);
      return missing.length > 0 ? { type: "fetch" } : null;
    } catch (e) {
      console.warn("talking didn’t begin:", e);
      const why = refusalOf(e);
      if (why !== "notOver" || Date.now() > until || go.isCalledOff) return { type: "refused", why };
      await sleep(AGAIN_MS);
    }
  }
};

const begin = async (key: string, knows: boolean, go: Go): Promise<void> => {
  if (go.isCalledOff) return;
  const why = hindrance(key);
  if (why) return steps(key, { type: "refused", why });
  const set = setOf(useSpeech.getState().speech, "talk");
  if (set && set.step.type !== "ready") return steps(key, { type: "fetch" });
  if ((!knows && !isKnown()) || isSentUntold(key)) return steps(key, { type: "explain" });
  steps(key, { type: "begins" });
  await followingTalk();
  const isClosed = await comesTo(() => running() === null || go.isCalledOff, CLOSES_MS);
  const step: Step | null = go.isCalledOff ? null : isClosed ? await opens(key, go) : { type: "refused", why: "notOver" };
  useTalking.setState({ attempt: step && !go.isCalledOff ? { key, step } : null });
  if (go.isCalledOff && running() === key) await ends();
};

/** The go under way, if any, and when the last is over. */
let now: Go | null = null;
let over: Promise<void> = Promise.resolve();
/** The end asked for last, until the next beginning. */
let lastEnd: object | null = null;

/** Begins to talk with the agent at `key`, once however often it is asked;
 *  `knows`, what the microphone is for. */
export const start = (key: string, knows = false): void => {
  if (now && !now.isCalledOff) return;
  const go: Go = { isCalledOff: false };
  lastEnd = null;
  useTalking.setState({ ending: null });
  now = go;
  over = over
    .then(() => begin(key, knows, go))
    .catch((e: unknown) => {
      console.warn("talking didn’t begin:", e);
      steps(key, { type: "refused", why: "failed" });
    })
    .finally(() => {
      if (now === go) now = null;
    });
};

/** Begins it once the person was told what comes of what they say; `ofOpenAI`,
 *  that it goes there. */
export const startTold = (key: string, ofOpenAI: boolean): void => {
  if (ofOpenAI) localStorage.setItem(KNOWN_SENT, "1");
  start(key, true);
};

const ends = async (): Promise<void> => {
  const own = (lastEnd = {});
  useTalking.setState({ ending: "asked" });
  asks(endTalking());
  const isOver = await comesTo(() => running() === null, ENDS_MS);
  if (lastEnd === own) useTalking.setState({ ending: isOver ? null : "late" });
};

export const end = (): void => {
  if (now) now.isCalledOff = true;
  void ends();
};

/** Takes the person to talking with the agent at `key`, and begins it unless
 *  they talk with someone already. */
export const talkWith = (key: string): void => {
  showTalk(key);
  if (running() !== null && !now?.isCalledOff && !isEnd(useSpoken.getState().view?.why ?? null)) return;
  choose(key);
  start(key);
};

/** Ends what goes on, and then talks with the agent at `key`. */
export const talkInstead = (key: string): void => {
  end();
  choose(key);
  start(key);
};

/** Ends what is only beginning, and leaves its screen. */
export const callOff = (): void => {
  end();
  back();
};

/** The person has seen why talking couldn't begin. */
export const dropAttempt = (): void => {
  if (useTalking.getState().attempt?.step.type !== "begins") useTalking.setState({ attempt: null });
};

export const leave = (): void => {
  dropAttempt();
  back();
};

/** Takes the person to what they write with the agent at `key`. */
export const toChat = (key: string): void => {
  dropAttempt();
  choose(key);
  show("chat");
};

export const mute = (on: boolean): void => asks(muteTalk(on));

/** `drops`, what was said since they pressed isn't sent. */
export const hold = (on: boolean, drops = false): void => asks(holdToTalk(on, drops));

/** Whether the person is listened to all the while or as they press, now and
 *  the next time. One who presses to talk needn't unmute first. */
export const listen = (how: TalkListening): void => {
  localStorage.setItem(LISTENS, how);
  useTalking.setState({ listens: how });
  asks(listenAs(how));
  if (how === "held" && useSpoken.getState().view?.microphone === "muted") mute(false);
};

const isToTell = (isUntold: boolean): void => {
  if (useTalking.getState().isUntold === isUntold) return;
  if (isUntold) localStorage.setItem(UNTOLD, "1");
  else localStorage.removeItem(UNTOLD);
  useTalking.setState({ isUntold });
};

/** The person has seen how the last conversation ended. */
export const seen = (): void => isToTell(false);

/** Remembers what the person is still to be told of `view`, and that the
 *  microphone has been on. */
const notes = (view: TalkView | null): void => {
  if (!view) return;
  if (view.microphone === "on") localStorage.setItem(KNOWN, "1");
  if (view.phase !== "ended") return isToTell(true);
  if (view.why === "asked" || view.why === "removed") seen();
  useTalking.setState({ ending: null });
};

/** Takes the person back to a conversation that goes on as the app opens, once
 *  the native side says that there is one. */
export const listenToTalk = async (): Promise<void> => {
  useSpoken.subscribe(({ view }) => notes(view));
  notes(useSpoken.getState().view);
  while (!(await followingTalk())) await sleep(FOLLOWS_AGAIN_MS);
  const key = running();
  if (key && useNav.getState().over.length === 0) showTalk(key);
  // The app itself was closed since, and nothing is known of an end.
  if (!key && !useSpoken.getState().view) seen();
};

/** What the agent at `key` is called. */
export const useAgentName = (key: string): string => {
  const { place, id } = partsOf(key);
  const was = useChats((s) => s.chats[key]?.name ?? null);
  return useLive((s) => agentOn(s.desks[place], id, was).name) ?? "your agent";
};
