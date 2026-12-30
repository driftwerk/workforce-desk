// What may be charged as extra usage is asked of the person first, with the
// hub's own warning, wherever they started it from: one dialog (CostDialog),
// whose button alone sends their yes. A yes is for the one thing asked
// about: never kept, and never sent again by Desk itself.

import { create } from "zustand";
import { atLimit, HubError } from "../hub/client";

/** One warning waiting on the person. */
export interface CostAsk {
  id: number;
  /** The warning, a paragraph each. */
  said: readonly string[];
  /** Sends it with the person's yes: the dialog's button alone calls it. */
  send: () => Promise<void>;
  close: () => void;
}

export const useCost = create<{ asks: CostAsk[] }>(() => ({ asks: [] }));

/** What the person said yes to, done. */
export interface Went<T> {
  done: T;
  /** They closed the dialog while it was under way: it was done all the
   *  same, and nothing after it follows by itself. */
  closed: boolean;
}

let last = 0;

/** Asks the person before `send`, which carries their yes: what it did, or
 *  null when they closed the dialog without one. A refusal shows in the
 *  dialog, and is thrown only once that was closed. */
export const askCost = <T>(said: readonly string[], send: () => Promise<T>): Promise<Went<T> | null> =>
  new Promise((resolve, reject) => {
    const id = ++last;
    let closed = false;
    let running: Promise<void> | null = null;
    const ask: CostAsk = {
      id,
      said,
      send: () =>
        (running ??= send().then(
          (done) => resolve({ done, closed }),
          (e: unknown) => {
            running = null;
            if (closed) reject(e);
            throw e;
          },
        )),
      close: () => {
        closed = true;
        useCost.setState((s) => ({ asks: s.asks.filter((a) => a.id !== id) }));
        if (!running) resolve(null);
      },
    };
    useCost.setState((s) => ({ asks: [...s.asks, ask] }));
  });

/** `first`, and where the hub warns that it may be charged, `anyway` once
 *  the person says yes: null when they don't. */
export const orAsk = async <T>(first: () => Promise<T>, anyway: () => Promise<T>): Promise<Went<T> | null> => {
  try {
    return { done: await first(), closed: false };
  } catch (e) {
    if (!atLimit(e)) throw e;
    return askCost([e.message], anyway);
  }
};

/** `orAsk` for what starts a session: null when the person said no. The
 *  dialog keeps only a refusal of their yes. Anything else that goes wrong
 *  after it closes the dialog and is thrown: the session may be there all
 *  the same, so whoever asked looks first, and the button can't start a
 *  second. */
export const orAskToStart = async <T>(first: () => Promise<T>, anyway: () => Promise<T>): Promise<{ done: T } | null> => {
  const went = await orAsk<{ done: T } | { failed: unknown }>(
    async () => ({ done: await first() }),
    async () => {
      try {
        return { done: await anyway() };
      } catch (e) {
        if (atLimit(e) || (e instanceof HubError && e.status === 403)) throw e;
        return { failed: e };
      }
    },
  );
  if (!went) return null;
  if ("failed" in went.done) throw went.done.failed;
  return went.done;
};

/** Gives the keyboard back to `button` once the person said no: it was off
 *  while the dialog was open, so closing that left the focus nowhere. */
export const backTo = (button: { current: HTMLElement | null }): void =>
  void setTimeout(() => {
    if (document.activeElement === document.body) button.current?.focus();
  });
