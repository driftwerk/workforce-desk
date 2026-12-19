import { useState } from "react";
import { HubError, noRoute } from "../hub/client";
import { plainError } from "../ui/plainError";
import type { DecisionLine } from "../hub/types";
import { settledAlready, useCards } from "./cards";

// Undoing what the boss did, wherever its line is drawn.

/** What came of an undo, by decision, for as long as Desk runs: a line
 *  drawn again says so at once. */
const undoneHere = new Map<string, string>();

export const UNDO_LABEL: Record<NonNullable<DecisionLine["undo"]>, string> = {
  undo: "Undo",
  correct: "Correct",
  stop: "Stop it",
  resume: "Resume",
};

/** Undoing decision `id`, on the hub keeping it: what came of it (kept
 *  for as long as Desk runs), whether it can't be after all, the hub's
 *  problem, and whether Desk reaches that hub. */
export function useUndo(id: string, undoneAlready: boolean) {
  const { cards, connected } = useCards();
  const [undone, setUndone] = useState<string | null>(undoneHere.get(id) ?? null);
  // A decision that can't be undone after all: no button to press again.
  const [fixed, setFixed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const done = (said: string) => {
    undoneHere.set(id, said);
    setUndone(said);
  };
  const undo = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await cards().undoDecision(id);
      done(r?.done ?? "");
    } catch (e) {
      // Undone already elsewhere, or gone with its session from the hub
      // keeping it: it shows so.
      if (settledAlready(e) || (e instanceof HubError && e.status === 404 && !noRoute(e))) done("");
      else {
        if (e instanceof HubError && e.status === 400) setFixed(true);
        setProblem(plainError(e));
      }
    }
    setBusy(false);
  };
  // Undone here, or elsewhere as the message now says.
  return { undone, isUndone: undone !== null || undoneAlready, fixed, busy, problem, undo, connected };
}
