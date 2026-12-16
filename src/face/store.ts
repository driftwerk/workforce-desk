import { create } from "zustand";

/** What's known of the model the talking head wears: each choice made
 *  (choosing the same file again still counts), who made it, and why it
 *  couldn't be shown, if it couldn't. */
interface FaceStore {
  chosen: number;
  terms: string | null;
  failure: string | null;
}

export const useFaceStore = create<FaceStore>(() => ({ chosen: 0, terms: null, failure: null }));

/** A face was chosen: what was known of the last one goes. */
export const faceChosen = (): void => useFaceStore.setState((s) => ({ chosen: s.chosen + 1, terms: null, failure: null }));
