import { create } from "zustand";
import { agentOn } from "./agents";
import { choose, followingTalk, startTalking, useChats } from "./chat";
import { partsOf } from "./keys";
import { useLive } from "./live";
import { endTalk, holdToTalk, listenAs, muteTalk, type Listens, type TalkEnd, type TalkPause, type TalkView } from "./native";
import { back, showTalk, useNav } from "./nav";
import { isWorkspace, placeOf, type Place } from "./places";
import { setOf, useSpeech } from "./speech";
import { runningIn, useSpoken } from "./spoken";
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
 *  their answer. */
export type Stand = "starting" | "listening" | "hearing" | "resting" | "thinking" | "asking" | "speaking" | "muted" | "paused" | "ending" | "ended";

/** How `view` stands; none is of one that has only been asked for. */
export const standOf = (view: TalkView | null): Stand => {
  if (!view) return "starting";
  const { phase, why, microphone, listens, isHeld, hears, asks } = view;
  if (phase === "ended") return "ended";
  if (isEnd(why)) return "ending";
  if (phase === "thinking" && asks.length > 0) return "asking";
  if (phase !== "listening") return phase;
  if (microphone === "muted") return "muted";
  if (microphone === "off") return "starting";
  if (listens === "held" && !isHeld) return "resting";
  return hears ? "hearing" : "listening";
};

/** Why nothing began. */
export type Refusal = "unreached" | "notConnected" | "another" | "readOnly" | "gone" | "notOver" | "notAllowed" | "failed";

/** Where beginning to talk stands: it is under way, waits for the person to
 *  have the voice fetched or to know what the microphone is for, or can't. */
export type Step = { type: "begins" } | { type: "fetch" } | { type: "explain" } | { type: "refused"; why: Refusal };

interface Talking {
  /** What the person asked for that hasn't come to a conversation. */
  attempt: { key: string; step: Step } | null;
  /** The end the person has seen, or that needs no telling. */
  told: TalkView | null;
  /** How the person wants to be listened to. */
  listens: Listens;
}

const LISTENS = "talk-listens";
/** Kept once the microphone has been on: the person knows what it's for. */
const KNOWN = "talk-known";
/** How long the last conversation is given to close. */
const CLOSES_MS = 8_000;
const AGAIN_MS = 400;

export const useTalking = create<Talking>(() => ({ attempt: null, told: null, listens: localStorage.getItem(LISTENS) === "held" ? "held" : "open" }));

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

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether something the person can see to keeps the phone from `place`. */
const isKeptFrom = (place: Place): boolean => (isWorkspace(place) ? workspaceTrouble(place.state) : troubleWith(place)) !== null;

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
const REFUSED: Readonly<Record<string, Refusal | "missing">> = { another: "another", notConnected: "notConnected", notOver: "notOver", notAllowed: "notAllowed", noSuch: "gone", missing: "missing" };

const refusalOf = (e: unknown): Refusal | "missing" => {
  const code = typeof e === "object" && e !== null && "code" in e ? String(e.code) : "";
  return Object.hasOwn(REFUSED, code) ? REFUSED[code]! : "failed";
};

/** Asked for one after the other: the next is given only once the last was. */
let asked: Promise<unknown> = Promise.resolve();
const asks = (what: () => Promise<void>): void => {
  asked = asked.then(what).catch((e: unknown) => console.warn("the spoken conversation didn’t take it:", e));
};

/** One go at beginning to talk, which the person may call off. */
interface Go {
  isCalledOff: boolean;
}

const opens = async (key: string, go: Go): Promise<Step | null> => {
  const until = Date.now() + CLOSES_MS;
  for (;;) {
    try {
      const missing = await startTalking(key);
      return missing.length > 0 ? { type: "fetch" } : null;
    } catch (e) {
      console.warn("talking didn’t begin:", e);
      const why = refusalOf(e);
      if (why === "missing") return { type: "fetch" };
      if (why !== "notOver" || Date.now() > until || go.isCalledOff) return { type: "refused", why };
      await sleep(AGAIN_MS);
    }
  }
};

const begin = async (key: string, knows: boolean, go: Go): Promise<void> => {
  const why = hindrance(key);
  if (why) return steps(key, { type: "refused", why });
  const set = setOf(useSpeech.getState().speech, "talk");
  if (set && set.step.type !== "ready") return steps(key, { type: "fetch" });
  if (!knows && !localStorage.getItem(KNOWN)) return steps(key, { type: "explain" });
  steps(key, { type: "begins" });
  await followingTalk();
  const isClosed = await comesTo(() => running() === null || go.isCalledOff, CLOSES_MS);
  const step: Step | null = go.isCalledOff ? null : isClosed ? await opens(key, go) : { type: "refused", why: "notOver" };
  useTalking.setState({ attempt: step && !go.isCalledOff ? { key, step } : null });
  if (step || running() !== key) return;
  if (go.isCalledOff) return ends();
  if (useTalking.getState().listens === "held") asks(() => listenAs("held"));
};

/** The go under way, if any, and when the last is over. */
let now: Go | null = null;
let over: Promise<void> = Promise.resolve();

/** Begins to talk with the agent at `key`, once however often it is asked;
 *  `knows`, what the microphone is for. */
export const start = (key: string, knows = false): void => {
  if (now && !now.isCalledOff) return;
  const go: Go = { isCalledOff: false };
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

const ends = (): void => void endTalk().catch((e: unknown) => console.warn("the spoken conversation didn’t end:", e));

export const end = (): void => {
  if (now) now.isCalledOff = true;
  ends();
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

/** Leaves the screen; what couldn't begin is over with. */
export const leave = (): void => {
  if (useTalking.getState().attempt?.step.type !== "begins") useTalking.setState({ attempt: null });
  back();
};

export const mute = (on: boolean): void => asks(() => muteTalk(on));

export const hold = (on: boolean): void => asks(() => holdToTalk(on));

/** Whether the person is listened to all the while or as they press, now and
 *  the next time. One who presses to talk needn't unmute first. */
export const listen = (how: Listens): void => {
  localStorage.setItem(LISTENS, how);
  useTalking.setState({ listens: how });
  asks(() => listenAs(how));
  if (how === "held" && useSpoken.getState().view?.microphone === "muted") mute(false);
};

/** The person has seen how the last conversation ended. */
export const seen = (): void => useTalking.setState({ told: useSpoken.getState().view });

/** Whether the person is still to be told how the last conversation ended. */
export const isUntold = (view: TalkView | null, told: TalkView | null): boolean =>
  view?.phase === "ended" && view !== told && view.why !== "asked" && view.why !== "removed";

/** Takes the person back to a conversation that goes on as the app opens, and
 *  remembers that the microphone has been on. */
export const listenToTalk = async (): Promise<void> => {
  useSpoken.subscribe(({ view }) => view?.microphone === "on" && localStorage.setItem(KNOWN, "1"));
  await followingTalk();
  const { view } = useSpoken.getState();
  const key = running();
  if (view?.phase === "ended") seen();
  else if (key && useNav.getState().over.length === 0) showTalk(key);
};

/** What the agent at `key` is called. */
export const useAgentName = (key: string): string => {
  const { place, id } = partsOf(key);
  const was = useChats((s) => s.chats[key]?.name ?? null);
  return useLive((s) => agentOn(s.desks[place], id, was).name) ?? "your agent";
};
