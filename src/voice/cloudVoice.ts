import { providerById } from "../settings/voiceCatalog";
import type { VoiceSpec } from "../platform";
import type { Problem } from "../ui/problem";

/** Why a cloud voice couldn't speak (`voice-cloud-failed`'s `reason`). */
export type CloudFailure = "gone" | "no-access" | "unavailable" | "no-key" | "other";

/** A cloud voice that couldn't speak a reply; Kokoro read it instead. */
export interface CloudVoiceFailed {
  provider: string;
  voice: string | null;
  reason: CloudFailure;
  /** The provider's own words, for Details. */
  detail: string;
}

/** A failure to tell the person about: whose voice, and what happened. */
export interface CloudVoiceProblem extends CloudVoiceFailed {
  /** The agent, by key, whose reply was being read; null when not known. */
  agent: string | null;
}

/** Whose reply was being read: the agent speaking, else the one agent whose
 *  own voice it is. */
export const whoseVoice = (failed: CloudVoiceFailed, speakingFor: string | null, agentVoices: Readonly<Record<string, VoiceSpec>>): string | null => {
  if (speakingFor) return speakingFor;
  const owners = Object.entries(agentVoices).filter(([, v]) => v.provider === failed.provider && (v.voice ?? null) === failed.voice);
  const [only, ...more] = owners;
  return only && more.length === 0 ? only[0] : null;
};

/** What a failure is kept as, so each is said once while Desk runs: the
 *  same voice failing the same way says nothing new. */
export const failureKey = (p: CloudVoiceProblem): string => `${p.agent ?? ""}\u0000${p.provider}\u0000${p.voice ?? ""}\u0000${p.reason}`;

/** The failure in plain words, with the fix most likely to help: another
 *  voice when this one is gone or not allowed, a voice key when there's none. */
export const cloudVoiceProblem = (
  p: CloudVoiceProblem,
  name: string | null,
  fixes: { pickVoice: () => void; addKey: () => void },
): Problem => {
  const provider = providerById(p.provider)?.name ?? p.provider;
  const whose = name ? `${name}’s ${provider} voice` : `The ${provider} voice`;
  const instead = name ? `so Desk’s own voice read ${name}’s reply instead` : "so Desk’s own voice read the reply instead";
  const pick: Problem["fix"] = { label: "Pick a new voice", run: fixes.pickVoice };
  const what = "reading a reply aloud";
  switch (p.reason) {
    case "gone":
      return { plain: `${whose} no longer exists on ${provider}, ${instead}. Pick another voice.`, fix: pick, details: p.detail, what };
    case "no-access":
      return {
        plain: `${provider} won’t let Desk use ${name ? `${name}’s voice` : "this voice"}: it’s private to another account, or ${provider} no longer accepts Desk’s key. ${capital(instead)}.`,
        fix: pick,
        details: p.detail,
        what,
      };
    case "unavailable":
      return { plain: `${provider} isn’t serving ${name ? `${name}’s voice` : "this voice"} right now, ${instead}. It may pass, and the voice is tried again on the next reply; if it keeps failing, pick another voice.`, fix: pick, details: p.detail, what };
    case "no-key":
      return { plain: `Desk has no ${provider} key, ${instead}.`, fix: { label: "Add the key", run: fixes.addKey }, details: p.detail, what };
    default:
      return { plain: `${whose} couldn’t speak, ${instead}.`, fix: pick, details: p.detail, what };
  }
};

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
