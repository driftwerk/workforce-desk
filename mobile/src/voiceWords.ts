import { HubError } from "../../src/hub/client";
import { said, unanswered } from "./errors";
import type { VoiceHere } from "./native";
import { Unplayed } from "./sample";
import { HERE, type Lookup, type Provider, type Voice, type Voices } from "./voices";

export const OPEN_DESK_ONCE = "Open Desk on your computer once to use its voices here.";
export const UPDATE_DESK = "Update Desk on your computer to use its voices here.";
export const WAITS = {
  away: "Saved on your computer when it’s connected.",
  unused: "Used once your computer is connected.",
  untaken: "Your computer hasn’t taken this yet. Desk keeps trying.",
};
export const UNPLAYED = "This iPhone couldn’t play it. Try again.";
const NOT_CONNECTED = "Your computer isn’t connected.";
const NO_ANSWER = "Your computer didn’t answer. Try again in a moment.";

export const addKey = ({ name }: Pick<Provider, "name">): string => `Add your ${name} key in Desk on your computer: Settings, Voice, ${name}.`;

/** Why a choice wasn't taken. */
export const notTaken = (e: HubError): string => {
  switch (e.code) {
    case "not_moved":
      return OPEN_DESK_ONCE;
    case "voice_unknown":
      return "Your computer no longer has that voice. Choose another.";
    default:
      return said(e);
  }
};

/** What a voice is known as. */
export interface Named {
  name: string;
  /** What it's like, if anyone has said. */
  description: string | null;
  /** Who makes it. */
  maker: string;
  /** The model it speaks with, where its provider has several. */
  model: string | null;
}

export const HERE_NAME = "Kokoro";

export const modelOf = (provider: Provider, voice: Voice): Provider["models"][number] | undefined => provider.models.find((m) => m.id === voice.model) ?? provider.models[0];

/** Who `voice` is, by the name the person gave it, else its provider's, else
 *  its id. */
export const nameVoice = (voices: Voices, here: readonly VoiceHere[], voice: Voice): Named => {
  const provider = voices.providers.find((p) => p.id === voice.provider);
  const listed = [...voices.custom.filter((c) => c.provider === voice.provider), ...(voice.provider === HERE ? here : (provider?.voices ?? []))].find((v) => v.id === voice.voice);
  const maker = voice.provider === HERE ? HERE_NAME : (provider?.name ?? voice.provider);
  return {
    name: listed?.name ?? voice.voice ?? maker,
    description: listed?.description || null,
    maker,
    model: provider && provider.models.length > 1 ? (modelOf(provider, voice)?.name ?? null) : null,
  };
};

/** Who this iPhone asks itself, with the key your computer gave it. */
const DIRECT = "Fish Audio";

/** Where the words go of an agent whose voice `maker` makes. */
export const sentWords = (maker: string, whose: string, voice = `${whose} voice`): string => `${maker} makes ${voice}, so the words of ${whose} replies go to it${maker === DIRECT ? ", straight from this iPhone or" : ""} through your computer.`;

/** Where the words go that `voice` says. */
export const privacyWords = (voice: Voice, maker: string, whose: string): string =>
  voice.provider === HERE ? "Made on this iPhone. Nothing is sent." : sentWords(maker, whose, "this voice");

/** Where the words go of the agents whose voices `makers` make. */
export const allSentWords = (makers: readonly string[]): string =>
  makers.length === 0
    ? "Your agents’ voices are made on this iPhone. Nothing is sent."
    : `${makers.join(" and ")} ${makers.length === 1 ? "makes" : "make"} voices for your agents, so the words of those agents’ replies go to ${makers.length === 1 ? "it" : "them"}${makers.includes(DIRECT) ? ", straight from this iPhone or" : ""} through your computer.`;

/** Why a sample didn't come from `provider`. */
export const sampleWords = (e: unknown, provider: string, isOnline: boolean): string => {
  if (e instanceof Unplayed) return UNPLAYED;
  if (unanswered(e)) return isOnline ? NO_ANSWER : NOT_CONNECTED;
  switch ((e as HubError).code) {
    case "no_key":
      return addKey({ name: provider });
    case "voice_gone":
      return `${provider} no longer has that voice.`;
    case "no_access":
      return `Your ${provider} key can’t use that voice.`;
    case "no_credit":
      return `${provider} has no credit left.`;
    case "busy":
      return `${provider} is busy right now. Try again in a moment.`;
    case "daily_limit":
      return LIMIT;
    default:
      return said(e);
  }
};

const LIMIT = "This phone has reached today’s limit for voices made on your computer. Try again tomorrow.";

/** Why a voice that was found can't be added. */
export const cantSpeak = (e: unknown, provider: string, isOnline: boolean): string => {
  const why = sampleWords(e, provider, isOnline);
  const isOfVoice = !unanswered(e) && !["no_key", "busy", "daily_limit", "too_fast"].includes((e as HubError).code ?? "");
  return isOfVoice ? `${provider} found that voice but couldn’t speak with it. ${why}` : why;
};

/** A look-up in plain words, for anything but a found voice. */
export const lookupWords = (looked: Exclude<Lookup, { state: "found" }>, provider: Provider): string => {
  switch (looked.state) {
    case "not-found":
      return `${provider.name} has no voice with that id. Check it, and that it’s shared with your account if it’s private.`;
    case "no-key":
      return addKey(provider);
    case "key-refused":
      return `Your ${provider.name} key can’t read that voice: ${looked.message}`;
    case "failed":
      return looked.message;
  }
};

/** Why the computer couldn't look a voice up, add or remove one. */
export const askedWords = (e: unknown, isOnline: boolean): string => {
  if (unanswered(e)) return isOnline ? NO_ANSWER : NOT_CONNECTED;
  const { code } = e as HubError;
  return code === "daily_limit" ? LIMIT : notTaken(e as HubError);
};
