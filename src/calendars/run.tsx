import { useState } from "react";
import { plainError } from "../ui/plainError";

/** What went wrong, in words, where it happened. */
export function Said({ said, className = "" }: { said: string | null; className?: string }) {
  return (
    said && (
      <p className={`small state-blocked ${className}`.trim()} role="alert">
        {said}
      </p>
    )
  );
}

/** Runs what a control does: busy while it runs, and what went wrong
 *  said in words (or said straight away with `say`). */
export const useRun = () => {
  const [busy, setBusy] = useState(false);
  const [said, say] = useState<string | null>(null);
  const run = async (act: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    say(null);
    try {
      await act();
    } catch (e) {
      say(plainError(e));
    }
    setBusy(false);
  };
  return { busy, said, say, run };
};
