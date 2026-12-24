import { create } from "zustand";
import type { OnlyMyVoiceStatus, VoiceStatus, Who } from "./api";
import type { CloudVoiceProblem } from "./cloudVoice";
import { NOTHING_AMISS, type AudioAmiss } from "./view";
import type { Mood } from "../face/mood";

interface VoiceStore {
  status: VoiceStatus;
  /** What was last heard, and who it went to. */
  transcript: string;
  heardBy: string | null;
  /** A request is with an agent and its answer hasn't been spoken yet. */
  thinking: boolean;
  /** The agents, by key, with a request said to them still unanswered. */
  waiting: Record<string, true>;
  /** Whose answer is being read aloud. */
  speakingFor: string | null;
  /** The agent, by key, whose update the speakers alone are playing, with
   *  no engine up to say it. */
  aside: string | null;
  /** The agent, by key, last spoken to while voice is on. */
  talkingWith: string | null;
  /** How the latest answer to something said read, for the talking head. */
  mood: Mood;
  /** Voice runs in this window (`useVoice` is mounted). */
  here: boolean;
  error: string | null;
  /** Why what was last heard went nowhere, until something more is. */
  notice: string | null;
  /** Whether Only my voice applies on the microphone in use. */
  onlyMyVoice: OnlyMyVoiceStatus;
  /** Who Only my voice last heard worth showing, a new object each time. */
  heard: { who: Who } | null;
  /** A cloud voice that couldn't speak and was read by Kokoro instead, until
   *  the person dismisses it. */
  cloudVoice: CloudVoiceProblem | null;
  /** What's amiss with the audio while a DM has the microphone. */
  audio: AudioAmiss;
}

export const useVoiceStore = create<VoiceStore>(() => ({
  status: { state: "off" },
  transcript: "",
  heardBy: null,
  thinking: false,
  waiting: {},
  speakingFor: null,
  aside: null,
  talkingWith: null,
  mood: "neutral",
  here: false,
  error: null,
  notice: null,
  onlyMyVoice: { state: "off" },
  heard: null,
  cloudVoice: null,
  audio: NOTHING_AMISS,
}));
