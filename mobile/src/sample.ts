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

/** The sound came, and this phone couldn't play it. */
export class Unplayed extends Error {}

/** Plays `sound` until it ends or is stopped; resolves once it is heard. */
const play = async (sound: Blob, onEnd: () => void): Promise<void> => {
  const url = URL.createObjectURL(sound);
  const audio = new Audio(url);
  stops = () => {
    audio.pause();
    URL.revokeObjectURL(url);
  };
  audio.onended = onEnd;
  try {
    await audio.play();
  } catch (e) {
    throw new Unplayed("the sample can’t be played", { cause: e });
  }
};

/** Has `voice` heard, as `computer` or the phone makes it, in place of any
 *  other sample. Resolves once it is heard, to whether it was, or was stopped
 *  before; rejects where it doesn't come, or is {@link Unplayed}. */
export const playSample = async (computer: string, voice: Voice, speed: number): Promise<boolean> => {
  stopSample();
  const mine = asked;
  const isMine = () => mine === asked;
  const ends = () => isMine() && stopSample();
  useSampling.setState({ key: sampleKey(voice), step: "getting" });
  try {
    const sound = await soundOf(computer, voice, speed);
    if (!isMine()) return false;
    useSampling.setState({ step: "playing" });
    await play(sound, ends);
    return isMine();
  } catch (e) {
    if (!isMine()) return false;
    ends();
    throw e;
  }
};
