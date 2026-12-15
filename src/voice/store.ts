import { create } from "zustand";
import type { OnlyMyVoiceStatus, VoiceStatus, Who } from "./api";
import type { CloudVoiceProblem } from "./cloudVoice";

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
  /** What an agent last answered something said to it, or that it couldn't. */
  reply: string | null;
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
}

export const useVoiceStore = create<VoiceStore>(() => ({
  status: { state: "off" },
  transcript: "",
  heardBy: null,
  thinking: false,
  waiting: {},
  speakingFor: null,
  reply: null,
  here: false,
  error: null,
  notice: null,
  onlyMyVoice: { state: "off" },
  heard: null,
  cloudVoice: null,
}));
