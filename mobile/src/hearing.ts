import type { LearnLanguage } from "../../src/voice/api";
import type { Speech, TalkView } from "./native";
import type { Place } from "./places";
import { setOf } from "./speech";
import { speakerNow, useSpeaker, useVoices, useVoicesOf, type Voices, type Whose } from "./voices";
import { addKey } from "./voiceWords";

const LANGUAGES: Record<LearnLanguage, string> = {
  "pt-BR": "Brazilian Portuguese",
  "pt-PT": "European Portuguese",
  es: "Spanish",
  fr: "French",
  it: "Italian",
  de: "German",
  nl: "Dutch",
  ja: "Japanese",
  zh: "Mandarin Chinese",
  ko: "Korean",
};

/** Those that no model of the phone knows. */
const ONLY_THERE: ReadonlySet<string> = new Set<LearnLanguage>(["ja", "zh", "ko"]);

/** What an agent is heard in. */
export interface Hearing {
  /** More languages than English. */
  more: boolean;
  /** The language that the person learns with it. */
  learning: string | null;
  /** Only OpenAI understands that one, not the phone itself. */
  isOnlyThere: boolean;
  /** What they say goes to OpenAI, through their computer. */
  isSent: boolean;
}

/** What an agent is heard in, as the native side reads it too: what this phone
 *  doesn't know counts as not set. */
export const heardIn = ({ hearing, hears }: Voices, { place, agent }: Whose): Hearing => {
  const kept = Array.isArray(hearing) ? hearing.find((h) => h?.place === place && h.agent === agent) : undefined;
  if (kept?.more !== true) return { more: false, learning: null, isOnlyThere: false, isSent: false };
  const learning = Object.entries(LANGUAGES).find(([code]) => code === kept.learning)?.[1] ?? null;
  return { more: true, learning, isOnlyThere: learning !== null && ONLY_THERE.has(kept.learning!), isSent: learning !== null && hears === true };
};

/** What `agent` of `place` is heard in, as far as its computer has said. */
export const useHearing = (place: Place | undefined, agent: string): Hearing | null => {
  const speaker = useSpeaker(place);
  const voices = useVoicesOf(speaker?.computer.id ?? "");
  return speaker && voices ? heardIn(voices, { place: speaker.place, agent }) : null;
};

const hearingNow = (place: Place | undefined, agent: string): Hearing | null => {
  const speaker = speakerNow(place);
  const voices = speaker && useVoices.getState().voices[speaker.computer.id];
  return voices ? heardIn(voices, { place: speaker.place, agent }) : null;
};

/** Whether the person learns a language with `agent` of `place`, as far as its
 *  computer has said: what they say then goes to OpenAI, or does as soon as
 *  there is a key. */
export const isLearntWith = (place: Place | undefined, agent: string): boolean => (hearingNow(place, agent)?.learning ?? null) !== null;

/** Whether `agent` of `place` is heard in more than English, in the same way. */
export const isHeardInMore = (place: Place | undefined, agent: string): boolean => hearingNow(place, agent)?.more === true;

/** Kept once the person was told that OpenAI hears what they say while they
 *  learn a language. */
const TOLD = "talk-openai-known";

export const isTold = (): boolean => localStorage.getItem(TOLD) !== null;

export const told = (): void => localStorage.setItem(TOLD, "1");

const notHere = (language: string): string => `This iPhone doesn’t understand ${language} by itself.`;

const CHOSEN = "You chose this in Desk on your computer.";

/** What `name` is heard in, and what that means; `isOld`, by a computer that
 *  doesn't share it. */
export const hearingWords = ({ more, learning, isOnlyThere, isSent }: Hearing, name: string, isOld: boolean): { title: string; text: string } => {
  if (learning !== null)
    return {
      title: `You’re learning ${learning}`,
      text: `${isSent ? sentToHear(name) : addKey({ name: "OpenAI" })} ${isOnlyThere ? notHere(learning) : `${isSent ? "If your computer can’t" : "Until then"}, this iPhone hears you itself.`} ${CHOSEN}`,
    };
  if (more) return { title: "More than English", text: `Portuguese, Spanish, French and other European languages too. ${CHOSEN}` };
  return { title: "English", text: isOld ? `Update Desk on your computer to talk with ${name} in more languages here.` : "You can choose more languages in Desk on your computer, in the agent’s settings." };
};

/** Where what the person says to `name` goes, while they learn a language. */
export const sentToHear = (name: string): string => `What you say to ${name} goes through your computer to OpenAI, which turns it into words.`;

/** The same before a conversation, which a key may be added during. */
export const maybeSentToHear = (name: string, { isSent, isOnlyThere, learning }: Hearing): string =>
  isSent ? sentToHear(name) : `Once your computer has your OpenAI key, what you say to ${name} goes through it to OpenAI, which turns it into words. ${isOnlyThere && learning !== null ? notHere(learning) : "Until then, this iPhone hears you itself."}`;

/** What is understood until the model for more than English is here. */
export const unfetchedWords = ({ isSent }: Pick<Hearing, "isSent">): string =>
  isSent
    ? "This iPhone itself understands only English until you fetch the model for more languages."
    : "Only English is understood until you fetch the model for more languages.";

const CANT_LOAD = "This iPhone couldn’t load the model for more languages";

/** What the phone itself doesn't understand of what an agent is heard in, while
 *  the model for that isn't here or couldn't be loaded; null if it may. */
export const lacksWords = (speech: Speech | null, hearing: Hearing): string | null => {
  const set = setOf(speech, "languages");
  if (!speech || !set || !hearing.more || hearing.isOnlyThere) return null;
  if (set.step.type !== "ready") return unfetchedWords(hearing);
  return speech.cantLoad ? `${CANT_LOAD}, so ${hearing.isSent ? "by itself it understands only English" : "only English is understood"}.` : null;
};

/** What is to be said as a conversation starts of why only English will be
 *  understood, as far as the page can tell: what OpenAI hears isn't. */
export const onlyEnglishAhead = (speech: Speech | null, hearing: Hearing | null): string | null => {
  if (!hearing?.more || hearing.isSent) return null;
  return hearing.isOnlyThere ? onlyEnglishWords("notFetched", hearing, false).words : lacksWords(speech, hearing);
};

/** Why only English is understood in a conversation now; `fetches`, the model
 *  for more is still to be fetched for it. */
export const onlyEnglishWords = (why: NonNullable<TalkView["onlyEnglish"]>, hearing: Hearing | null, isHere: boolean): { words: string; fetches: boolean } => {
  if (hearing?.isOnlyThere && hearing.learning !== null) {
    if (why === "next" && hearing.isSent) return { words: `From your next conversation, ${hearing.learning} is understood. ${notHere(hearing.learning)}`, fetches: false };
    return { words: `${hearing.isSent ? "Your computer can’t hear you just now." : addKey({ name: "OpenAI" })} ${notHere(hearing.learning)}`, fetches: false };
  }
  if (why === "cantLoad")
    return {
      words: hearing?.isSent ? "Your computer can’t hear you just now, and this iPhone couldn’t load the model for more languages. Until your computer can, only English is understood." : `${CANT_LOAD}, so only English is understood.`,
      fetches: false,
    };
  if (isHere || (why === "next" && hearing?.isSent)) return { words: "Only English is understood for now. From your next conversation, more languages are.", fetches: false };
  return {
    words: hearing?.isSent ? "Your computer can’t hear you just now. Until it can, or you fetch the model for more languages, only English is understood." : unfetchedWords({ isSent: false }),
    fetches: true,
  };
};
