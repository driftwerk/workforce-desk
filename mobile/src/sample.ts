import { create } from "zustand";
import { HubError } from "../../src/hub/client";
import { sampleVoice, sampleVoiceHere } from "./native";
import { runningIn, useSpoken } from "./spoken";
import { HERE, type Voice } from "./voices";

/** The sample that is fetched or heard: one at a time. */
interface Sampling {
  key: string | null;
  step: "getting" | "playing";
}

export const useSampling = create<Sampling>(() => ({ key: null, step: "getting" }));

export const sampleKey = ({ provider, model, voice }: Voice): string => [provider, model, voice].join("/");

let stops: () => void = () => undefined;
/** Counts what was asked for, so that what comes late isn't heard. */
let asked = 0;

export const stopSample = (): void => {
  asked++;
  stops();
  stops = () => undefined;
  useSampling.setState({ key: null });
};

useSpoken.subscribe((s) => runningIn(s) !== null && useSampling.getState().key !== null && stopSample());

const refusalIn = async (answer: Response): Promise<HubError> => {
  const { error = "", code } = (await answer.json().catch(() => ({}))) as { error?: string; code?: string };
  return new HubError(answer.status, error || `It answered ${answer.status}.`, code);
};

const soundOf = async (computer: string, voice: Voice, speed: number): Promise<Blob> => {
  const answer = await (voice.provider === HERE ? sampleVoiceHere(voice.voice ?? "", speed) : sampleVoice(computer, { ...voice, speed }));
  if (!answer.ok) throw await refusalIn(answer);
  return answer.blob();
};

const play = async (sound: Blob): Promise<void> => {
  const url = URL.createObjectURL(sound);
  const audio = new Audio(url);
  await new Promise<void>((resolve, reject) => {
    stops = () => {
      audio.pause();
      resolve();
    };
    audio.onended = () => resolve();
    audio.onerror = () => reject(new Error("the sample can’t be played"));
    audio.play().catch(reject);
  }).finally(() => URL.revokeObjectURL(url));
};

/** Has `voice` heard, as `computer` or the phone makes it, in place of any
 *  other sample. Rejects where it doesn't come; resolves to whether it was
 *  heard, once it plays. */
export const playSample = async (computer: string, voice: Voice, speed: number): Promise<boolean> => {
  stopSample();
  const mine = asked;
  const isMine = () => mine === asked;
  useSampling.setState({ key: sampleKey(voice), step: "getting" });
  try {
    const sound = await soundOf(computer, voice, speed);
    if (!isMine()) return false;
    useSampling.setState({ step: "playing" });
    void play(sound)
      .catch((e: unknown) => console.warn("a sample wasn’t heard:", e))
      .finally(() => isMine() && stopSample());
    return true;
  } catch (e) {
    if (!isMine()) return false;
    stopSample();
    throw e;
  }
};
