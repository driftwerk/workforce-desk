import { create } from "zustand";
import { dropVoice, followMyVoice, learnVoice, measureVoice, stopVoice, teachVoice, testVoice, type MyVoice, type Setup, type TeachStep, type TestPart } from "./native";

/** What the last recording came to, for the person. */
export type Said = { type: "kept"; seconds: number } | { type: "heard" } | { type: "learned" } | { type: "measured" } | { type: "stopped" } | { type: "notAllowed" } | { type: "refused"; why: string };

/** What the person does about their voice, a step or a part at a time. */
export type Going = "teach" | "test";

interface Known {
  /** Null until the native side has said. */
  mine: MyVoice | null;
  opened: Going | null;
  said: Said | null;
  /** The part of the test the person read last. */
  readLast: TestPart | null;
}

export const useMyVoice = create<Known>(() => ({ mine: null, opened: null, said: null, readLast: null }));

export const listenToMyVoice = (): Promise<void> => followMyVoice((mine) => useMyVoice.setState({ mine }));

export const TEACHES: readonly TeachStep[] = ["quiet-close", "quiet-far", "commands", "room-close", "room-far"];

export const stepAfter = (steps: readonly TeachStep[]): TeachStep | null => TEACHES.find((s) => !steps.includes(s)) ?? null;

const PARTS: readonly TestPart[] = ["quiet", "quiet-over-music", "read", "read-over-music"];

/** The part to record next: each once, then the two that are read in turn
 *  until the person was heard often enough; null once they were. */
export const partAfter = (test: MyVoice["test"], readLast: TestPart | null): TestPart | null => {
  const first = PARTS.find((p) => !test?.parts.includes(p));
  if (first) return first;
  if (test!.heard.trials >= test!.heard.needed) return null;
  return readLast === "read" ? "read-over-music" : "read";
};

/** What goes on, also where the page was loaded anew meanwhile. */
export const goingOn = ({ mine, opened }: Known): Going | null => opened ?? (mine?.steps.length ? "teach" : mine?.test ? "test" : null);

const isPassed = ({ verdict }: MyVoice["setups"][number]): boolean => verdict.passed;

export const passes = (mine: MyVoice | null): boolean => !!mine?.setups.some(isPassed);

/** Whether a setup hears by the phone's own microphone at `spot`. */
export const isAt = (setup: Setup, spot: MyVoice["spot"]): boolean => setup.spot === spot;

const failed = (e: unknown): Said => {
  switch (e) {
    case "cancelled":
      return { type: "stopped" };
    case "notAllowed":
      return { type: "notAllowed" };
    default:
      return { type: "refused", why: String(e) };
  }
};

const does = async (what: () => Promise<Said>): Promise<void> => {
  useMyVoice.setState({ said: null });
  useMyVoice.setState({ said: await what().catch(failed) });
};

const opens = (opened: Going | null): void => {
  useMyVoice.setState({ opened, said: null, readLast: null });
  void dropVoice().catch((e: unknown) => console.warn("what was recorded wasn’t dropped:", e));
};

export const startTeaching = (): void => opens("teach");
export const startTesting = (): void => opens("test");
export const callOffVoice = (): void => opens(null);

/** Makes something of what was recorded, which is then over with. */
const finishes = async (what: () => Promise<void>, came: Said): Promise<Said> => {
  await what();
  useMyVoice.setState({ opened: null, readLast: null, said: came });
  return came;
};

const learns = (): Promise<Said> => finishes(learnVoice, { type: "learned" });

export const finishTeaching = (): Promise<void> => does(learns);

/** Records `step`, and has Desk learn the voice after the last one. */
export const teach = (step: TeachStep): Promise<void> =>
  does(async () => {
    const isLast = stepAfter([...(useMyVoice.getState().mine?.steps ?? []), step]) === null;
    const seconds = await teachVoice(step);
    return isLast ? learns() : { type: "kept", seconds };
  });

export const finishTesting = (): Promise<void> => does(() => finishes(measureVoice, { type: "measured" }));

export const test = (part: TestPart): Promise<void> =>
  does(async () => {
    await testVoice(part);
    if (part === "read" || part === "read-over-music") useMyVoice.setState({ readLast: part });
    return { type: "heard" };
  });

export const stopRecording = (): void => void stopVoice().catch((e: unknown) => console.warn("the recording didn’t stop:", e));
