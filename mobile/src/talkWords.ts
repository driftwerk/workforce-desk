import type { TalkEnd, TalkLack, TalkPause, TalkView } from "./native";
import type { Refusal, Stand } from "./talking";

/** What the person is told, and what they can do. */
export interface Told {
  title: string;
  text: string;
}

const AGAIN = "Then try again.";

/** Why talking with `name` at `place` couldn't begin. */
export const refusalWords = (why: Refusal, name: string, place: string, remote: boolean): Told => {
  switch (why) {
    case "unreached":
      return { title: `You can’t talk with ${name} just now`, text: "" };
    case "notConnected":
      return { title: `You can’t talk with ${name} just now`, text: `This phone isn’t connected to ${place} yet. Give it a moment. ${AGAIN}` };
    case "another":
      return { title: "Another conversation is still going on", text: "You can talk with one agent at a time." };
    case "readOnly":
      return { title: `${name} can’t take messages from a phone`, text: `Talk to it in Desk on ${remote ? "your computer" : place}.` };
    case "gone":
      return { title: `${name} is no longer there`, text: "Choose another agent to talk with." };
    case "notOver":
      return { title: "The last conversation is still closing", text: `Give it a moment. ${AGAIN}` };
    case "noSound":
      return { title: "The microphone didn’t start", text: "Something else on the iPhone, such as a call, may be using it. Try again in a moment." };
    case "failed":
      return { title: "It didn’t start", text: "Something went wrong on this phone. Try again." };
  }
};

/** Why a conversation with `name` at `place` is over. */
export const endWords = (why: TalkEnd | null, name: string, place: string): Told => {
  switch (why) {
    case "asked":
      return { title: "You ended it", text: "The microphone is off." };
    case "idle":
      return { title: "Nobody spoke for a while", text: "So Desk stopped listening. The microphone is off." };
    case "tooHot":
      return { title: "Your iPhone got too hot", text: "Let it cool down before you talk again." };
    case "lost":
      return { title: "The connection was lost", text: `Desk kept trying to reach ${place}, then stopped. Check that it’s on and online.` };
    case "refusesPhone":
      return { title: `${place} no longer lets this phone in`, text: "Connect it again in Settings to talk with its agents." };
    case "mayNotHear":
      return { title: `This phone may not listen to ${name}`, text: "Allow it in Desk on your computer, then talk again." };
    case "updateDesk":
      return { title: `Talking needs a newer Desk on ${place}`, text: "Update Desk there, then talk again. You can still write to its agents." };
    case "tooOld":
      return { title: `${place} is too old to talk with`, text: "Ask its admin to update it. You can still write to its agents." };
    case "removed":
      return { title: `${place} is no longer on this phone`, text: "So the conversation ended. The microphone is off." };
    case "noVoice":
      return { title: "Desk’s voice didn’t start", text: "Try again. If it keeps happening, remove the speech models in Settings, then fetch them again." };
    case "failed":
      return { title: "Something went wrong", text: "So this conversation ended. What got there is in the chat." };
    default:
      return { title: "The conversation ended", text: "The microphone is off. If it keeps happening, look for an update of this app." };
  }
};

/** The person ended it, and it goes on. */
export const DIDNT_END = "It didn’t end. Try again.";

/** Why a conversation is paused. */
export const PAUSES: Record<TalkPause, Told> = {
  phoneCall: { title: "Paused for your call", text: "Desk goes on once the call is over." },
  unplugged: { title: "Your headphones went away", text: "Desk stopped, so that nobody else hears it." },
  interrupted: { title: "Something else has the sound", text: "Another app, or the iPhone itself, is using it." },
  noRoute: { title: "There’s no microphone to use", text: "Check what your iPhone is connected to." },
  soundReset: { title: "The iPhone’s sound stopped", text: "It should be back in a moment." },
  notAllowed: { title: "Desk may not use the microphone", text: "Turn it on in the iPhone’s Settings, then come back." },
  microphoneSilent: { title: "The microphone hears nothing", text: "Check that nothing covers it, and that Desk may use it." },
  microphoneDead: { title: "The microphone isn’t answering", text: "Desk keeps trying. If it stays like this, check that Desk may use it." },
  notStarting: { title: "The microphone won’t start", text: "Desk keeps trying." },
};

const LACKS: Record<Exclude<TalkLack, "notMoved">, (maker: string, name: string) => string> = {
  notConnected: () => "Your computer isn’t connected",
  computerSilent: () => "Your computer isn’t answering as it should",
  phoneRemoved: () => "Your computer has removed this phone",
  phoneNotAllowed: () => "Your computer doesn’t let this phone use its voices",
  slow: (maker) => `${maker} is slow right now`,
  unavailable: (maker) => `${maker} isn’t answering right now`,
  busy: (maker) => `${maker} is busy right now`,
  noKey: (maker) => `Desk on your computer has no ${maker} key`,
  voiceGone: (maker, name) => `${maker} no longer has ${name}’s voice`,
  noAccess: (maker, name) => `${maker} doesn’t let your key use ${name}’s voice`,
  noCredit: (maker) => `${maker} has no credit left`,
  dailyLimit: () => "This phone has reached today’s limit for voices made on your computer",
};

/** Why `name` has the phone's built-in voice, and not its own. */
export const lackWords = ({ why, provider }: NonNullable<TalkView["lacks"]>, name: string): string =>
  why === "notMoved"
    ? `Open Desk on your computer once to use its voices here. Until then ${name} has the built-in voice.`
    : `${LACKS[why](provider ?? "The voice’s provider", name)}, so ${name} has the built-in voice for now.`;

/** The pauses that the iPhone's Settings may put right. */
export const isForSettings = (why: TalkPause): boolean => ["notAllowed", "microphoneSilent", "microphoneDead"].includes(why);

/** Where the microphone is, whatever else goes on. Of one that was asked for
 *  and not heard of yet, nobody knows. */
export const microphoneWords = (view: TalkView | null, isAsked: boolean): string => {
  if (!view && isAsked) return "The microphone may be on";
  switch (view?.microphone) {
    case "muted":
      return "Muted";
    case "on":
      return "Microphone on";
    default:
      return "Microphone off";
  }
};

/** The same, and what it means for whoever is near, under `stand`. */
export const microphoneMeans = (view: TalkView | null, stand: Stand, isAsked: boolean): string => {
  if (view?.microphone === "muted") return stand === "muted" ? "Desk listens to nobody" : "Muted: Desk listens to nobody";
  const isUnused = view?.microphone === "on" && view.listens === "held" && !view.isHeld;
  return isUnused ? "Microphone on, used only while you press" : microphoneWords(view, isAsked);
};

/** The words that take the most room of those that may stand for how it is and
 *  for the microphone while the agent waits for the person. */
export const roomiest = (view: TalkView, name: string): { stands: readonly [string, string]; microphone: string } => {
  const isHeld = view.listens === "held";
  return {
    stands: [standWords("asking", view, name), standWords(isHeld ? "resting" : "muted", view, name)],
    microphone: microphoneMeans({ ...view, microphone: isHeld ? "on" : "muted", isHeld: false }, "asking", true),
  };
};

/** A stand in a few words. */
export const standWords = (stand: Stand, view: TalkView | null, name: string): string => {
  switch (stand) {
    case "starting":
      return view?.microphone === "on" ? "Almost ready…" : "Starting…";
    case "listening":
      return "Listening";
    case "hearing":
      return "Hearing you";
    case "makingOut":
      return "Working out what you said…";
    case "resting":
      return "Press and hold to talk";
    case "thinking":
      return `${name} is thinking`;
    case "asking":
      return `${name} is waiting for you`;
    case "speaking":
      return `${name} is speaking`;
    case "muted":
      return "You’re muted";
    case "paused":
      return PAUSES[view!.why as TalkPause]?.title ?? "Paused";
    case "ending":
      return "Ending…";
    case "ended":
      return "Ended";
    case "unknown":
      return `In a conversation with ${name}`;
  }
};

/** What VoiceOver says of itself. What it says aloud while the microphone
 *  listens could be taken for the person's words, and would run over Desk's
 *  voice: what goes on then, Desk's voice says. */
export const spokenUp = (stand: Stand, view: TalkView | null, name: string, place: string): string | null => {
  if (view?.saying || view?.microphone === "on") return null;
  switch (stand) {
    case "ended":
      return `Ended. ${endWords(view!.why as TalkEnd, name, place).title}`;
    case "thinking":
    case "speaking":
      return null;
    default:
      return standWords(stand, view, name);
  }
};
