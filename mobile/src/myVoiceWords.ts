import { isOver, MOST_LOST } from "../../src/voice/reading";
import type { Counted, RoomVerdict } from "../../src/voice/api";
import type { Everyone, MicrophoneMode, MyVoice, Setup, Spot, TalkListening, TeachStep, TestPart } from "./native";
import { passes } from "./myVoice";

export const SPOTS: Record<Spot, string> = { hand: "In my hand", table: "On a table", car: "In my car" };

const AT: Record<Spot, string> = { hand: "in your hand", table: "on a table", car: "in your car" };

const MODES: Partial<Record<MicrophoneMode, string>> = { voiceIsolation: ", with Voice Isolation", wideSpectrum: ", with Wide Spectrum" };

/** What `setup` is called, as in "Tested …". */
export const setupWords = ({ mode, ...by }: Omit<Setup, "mode"> & Partial<Setup>): string => byWords(by) + ((mode && MODES[mode]) ?? "");

const byWords = ({ spot, route }: Omit<Setup, "mode">): string => {
  if (!spot)
    switch (route) {
      case "wired":
        return "with wired headphones";
      case "handsFree":
        return "with a Bluetooth headset’s microphone";
      default:
        return "with the car’s microphone";
    }
  switch (route) {
    case "nowhere":
    case "phone":
      return AT[spot];
    case "bluetooth":
      return `${AT[spot]}, with the sound on Bluetooth`;
    default:
      return `${AT[spot]}, with the sound plugged in`;
  }
};

export const titled = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/** Whether more of what the person says is lost than may be. */
const losesThem = ({ lost }: RoomVerdict): boolean => !!lost && lost.errors / lost.trials > MOST_LOST;

/** How much of what they read came through, as a sentence. */
const cameWords = ({ errors, trials }: Counted): string => (errors ? `${errors} of the ${trials} sentences you read didn’t come through.` : `All ${trials} sentences you read came through.`);

/** What a test came to, in a sentence. */
export const verdictWords = (v: RoomVerdict): string => {
  if (v.passed) return `Desk tells your voice from others’ at least 99% of the time here, so it can listen only to you.${v.lost ? ` ${cameWords(v.lost)}` : ""}`;
  const [missed, answered] = [isOver(v.missed), isOver(v.accepted)];
  if (losesThem(v)) return "Desk tells your voice from others’ here, but more than 1 in 10 of the things you said didn’t come through. Hold to talk here instead.";
  if (missed && answered) return "Desk missed you too often, and took others for you too often.";
  if (missed) return "Desk missed you too often to be sure.";
  if (answered) return "Desk took others for you too often to be sure.";
  return "Desk didn’t hear enough to be sure. Test again.";
};

/** Whom Desk listens to, beside the name of it in the settings. */
export const mineWords = (mine: MyVoice): string => {
  if (!mine.isRead) return "Unlock the phone to see";
  if (mine.taughtAt === null) return "Desk doesn’t know your voice yet";
  if (!mine.isWanted) return "Off";
  return passes(mine) ? "On where it passed a test" : "Waits for a test it passes";
};

/** How each step of teaching is read. */
export const TEACH_WORDS: Record<TeachStep, { title: string; where: string }> = {
  "quiet-close": { title: "Somewhere quiet, up close", where: "Hold the phone as you usually do, and read this in your normal voice." },
  "quiet-far": { title: "At arm’s length", where: "Still somewhere quiet. Put the phone down at arm’s length." },
  commands: { title: "Short commands", where: "As you’d talk to Desk, with a pause between each." },
  "room-close": { title: "With some noise, up close", where: "Go where you usually talk to Desk, or let some noise in." },
  "room-far": { title: "With some noise, at arm’s length", where: "The same place, with the phone at arm’s length." },
};

const QUIET = "Say nothing for half a minute.";
const READING = "Read as you’d talk to Desk, with a pause between each. At the end, begin again at the top until the time is up.";

/** What the person does in a part of the test, with the phone at `spot`. */
export const partWords = (part: TestPart, spot: Spot): { title: string; text: string } => {
  const isCar = spot === "car";
  switch (part) {
    case "quiet":
      return { title: "Say nothing", text: `${QUIET} ${isCar ? "Leave the engine running, and the radio off." : "Let the room be as it usually is."} Others may talk.` };
    case "quiet-over-music":
      return { title: "Say nothing, with music on", text: `Play songs ${isCar ? "on the car’s radio" : "from another speaker, not from this phone"}, as loud as you usually have them. ${QUIET}` };
    case "read":
      return { title: "Read these aloud, with the music off", text: READING };
    case "read-over-music":
      return { title: "Read these aloud, with music on", text: READING };
  }
};

/** Why Desk hears everyone nearby, where that isn't as the person asked. */
const EVERYONE_FOR: Record<Exclude<Everyone, "off">, string> = {
  notTaught: "It doesn’t know your voice yet.",
  noModels: "What tells voices apart isn’t on this phone.",
  notTested: "It wasn’t tested with the phone like this.",
  notPassed: "With the phone like this, it can’t tell you from others well enough.",
  losesThem: "With the phone like this, too much of what you say would be lost.",
  tooHot: "Your iPhone is too hot to tell voices apart.",
  behind: "This iPhone can’t keep up with telling voices apart.",
  notStarted: "It listens only to you the next time you talk.",
};

/** Whom Desk hears as it `listens`, and why that isn't only the person.
 *  While they press, it is everyone. */
export const everyoneWords = (why: Everyone | null, listens: TalkListening): string => {
  const because = why && why !== "off" ? EVERYONE_FOR[why] : null;
  const isPut = listens === "held" ? "While you press, Desk hears everyone nearby." : why === null ? "Desk listens only to you." : "Desk hears everyone nearby, not only you.";
  return because ? `${isPut} ${because}` : isPut;
};
