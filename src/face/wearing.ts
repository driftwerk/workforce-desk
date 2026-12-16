import type { MicState } from "../voice/mic";
import { knownOf, USUAL, type Known } from "./store";

/** The agent, by key, the person is talking with: the one whose answer is
 *  being read aloud, else the one holding the microphone, else the one just
 *  called by name or whose cloud session is open, else the one last spoken
 *  to. */
export const facing = (
  voice: { speakingFor: string | null; called: string | null; talkingWith: string | null },
  mic: Pick<MicState, "talk" | "hold">,
): string | null => voice.speakingFor ?? mic.hold ?? mic.talk ?? voice.called ?? voice.talkingWith;

/** The face worn for `agent`: its own model, else the usual one, skipping
 *  any that couldn't be shown; null for Desk's own drawing. */
export const faceFor = (
  agent: string | null,
  own: Readonly<Record<string, string>>,
  usual: string | null,
  faces: Readonly<Record<string, Known>>,
): string | null =>
  [agent !== null && own[agent] ? agent : null, usual ? USUAL : null].find((face) => face !== null && !knownOf(faces, face).failure) ?? null;
