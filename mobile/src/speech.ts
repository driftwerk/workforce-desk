import { create } from "zustand";
import { cancelModels, fetchModels, followModels, type FetchOver, type ModelSet, type Speech, type SpeechModels } from "./native";

/** Whether Settings has a Voice page. The screen a conversation is held on
 *  turns it on: until then nothing here would use what the page fetches. */
export const HAS_VOICE: boolean = false;

/** The speech models on this phone; null until the native side has said. */
export const useSpeech = create<{ speech: Speech | null }>(() => ({ speech: null }));

export const listenToModels = (): Promise<void> => followModels((speech) => useSpeech.setState({ speech }));

export const setOf = (speech: Speech | null, name: ModelSet): SpeechModels | undefined => speech?.sets.find((s) => s.name === name);

/** Has `set` fetched over what the person chose. */
export const fetchSet = (set: ModelSet, over: FetchOver): void =>
  void fetchModels(set, over).catch((e: unknown) => console.warn("the speech models aren’t being fetched:", e));

export const cancelFetch = (): void => void cancelModels().catch((e: unknown) => console.warn("fetching wasn’t cancelled:", e));
