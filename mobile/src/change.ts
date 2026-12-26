import { useState } from "react";

const NOT_DONE = "This phone couldn’t do that just now. Unlock it, then try again.";
const NOT_A_NAME = "This phone can’t show that name. Try another.";

interface Change {
  busy: boolean;
  /** Why the last one wasn't made, in words for the person. */
  problem: string | null;
  /** Makes a change to what this phone keeps, false for a name it can't show,
   *  and then calls `onDone`. */
  change: (call: Promise<boolean | void>) => Promise<void>;
}

/** `notDone` is said of one that failed. */
export const useChange = (onDone: () => void, notDone = NOT_DONE): Change => {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const change = async (call: Promise<boolean | void>) => {
    setBusy(true);
    const problem = await call.then(
      (fits) => (fits === false ? NOT_A_NAME : null),
      (e: unknown) => {
        console.warn("something kept on this phone wasn’t changed:", e);
        return notDone;
      },
    );
    setBusy(false);
    setProblem(problem);
    if (problem === null) onDone();
  };
  return { busy, problem, change };
};
