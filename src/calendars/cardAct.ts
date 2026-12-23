import { useEffect, useRef, useState } from "react";
import type { DeskBatch, HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { plainError } from "../ui/plainError";
import { calendarsOf, type Act, type ActAnswer } from "./api";
import { endedText } from "./freeTime";
import { useCalendars } from "./store";

// A change one free-time card asks for, held by the card itself: made at
// once with Undo, or asked on the real approval card under it and said how
// it ended once the hub says your calendars changed.

export interface CardActState {
  busy: boolean;
  said: string | null;
  problem: string | null;
  /** The change to take back, while it can be. */
  undo: string | null;
  /** The approval card asking your go-ahead, while it asks. */
  card: DeskBatch | null;
  /** The change asked, and what is said once it's made. */
  asking: { id: string; done: string } | null;
}

const IDLE: CardActState = { busy: false, said: null, problem: null, undo: null, card: null, asking: null };

/** What the hub answered a change, as the card shows it. */
const answered = (answer: ActAnswer, done: string): CardActState =>
  "done" in answer
    ? { ...IDLE, said: done, undo: answer.done.undo ? answer.done.act : null }
    : {
        ...IDLE,
        said: `Waiting for your go-ahead: ${done.charAt(0).toLowerCase()}${done.slice(1)}`,
        card: answer.asking.batch,
        asking: { id: answer.asking.act, done },
      };

export function useCardAct(hub: HubAccount | undefined) {
  const [state, setState] = useState<CardActState>(IDLE);
  const seen = useCalendars((s) => s.seen);
  const asking = state.asking;
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  useEffect(() => {
    if (!hub || !asking) return;
    let stale = false;
    calendarsOf(hub)
      .acted(asking.id)
      .then(
        (acted) => acted,
        (e: unknown) => (e instanceof HubError && e.status === 404 ? null : undefined),
      )
      .then((acted) => {
        const ended = acted === undefined ? null : endedText(acted, asking.done);
        if (stale || !ended) return;
        setState({ ...IDLE, said: ended.said, undo: ended.undo ? asking.id : null });
      });
    return () => {
      stale = true;
    };
  }, [hub, asking, seen]);
  const run = async (ask: () => Promise<ActAnswer>, done: string) => {
    setState((s) => ({ ...s, busy: true, problem: null }));
    try {
      const answer = await ask();
      if (live.current) setState(answered(answer, done));
    } catch (e) {
      if (live.current) setState((s) => ({ ...s, busy: false, problem: plainError(e) }));
    }
  };
  return {
    ...state,
    make: (act: Act, done: string) => (hub ? run(() => calendarsOf(hub).act(act), done) : Promise.resolve()),
    undo: () => (hub && state.undo ? run(() => calendarsOf(hub).undo(state.undo!), "Taken back.") : Promise.resolve()),
    dismiss: () => setState(IDLE),
  };
}
