import { parse, stringify } from "smol-toml";
import { stable } from "../restore/store";

type Doc = Record<string, unknown>;

/** Voice providers the hub speaks with too (voice notes, clips). */
const HUB_SPEECH = new Set(["fish_audio", "elevenlabs", "openai"]);

/** An agent's config speaking with `voice` wherever the hub speaks for it;
 *  a voice the hub can't use (Kokoro, the live engines) leaves it on the
 *  hub's default. A voice it already has leaves it as it is. */
export const withVoice = (source: string, voice: { provider: string; model?: string; voice?: string }): string => {
  const doc = (source.trim() ? parse(source) : {}) as Doc;
  const llm = { ...((doc.llm ?? {}) as Doc) };
  const speech = HUB_SPEECH.has(voice.provider)
    ? Object.fromEntries(Object.entries({ provider: voice.provider, model: voice.model, voice: voice.voice }).filter(([, v]) => v !== undefined))
    : undefined;
  if (stable(speech) === stable(llm.speech)) return source;
  if (speech) llm.speech = speech;
  else delete llm.speech;
  doc.llm = llm;
  return stringify(doc) + "\n";
};
