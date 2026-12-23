import { useCallback, useEffect, useRef, useState } from "react";
import { reserveFloor, roomOf } from "../chat/activity";

/** The row of message `id` in `pane`, a DM's or a room's. */
const rowFor = (pane: HTMLElement, id: string): HTMLElement | null => {
  const v = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, "\\$&");
  const el = pane.querySelector<HTMLElement>(`[data-message-id="${v}"], [data-row="${v}"]`);
  return el?.closest<HTMLElement>(".room-msg") ?? el;
};

/** How much shorter `list` gets without its last child `spacer`, the gap
 *  before it too. */
const spanOf = (spacer: HTMLElement, list: HTMLElement): number => {
  const before = spacer.previousElementSibling?.getBoundingClientRect().bottom ?? list.getBoundingClientRect().top;
  return spacer.getBoundingClientRect().bottom - before;
};

/** Whether what `pane` holds getting `span` shorter at its end would move
 *  nothing in sight: the place it's scrolled to is still there without it. */
const freeToGo = (pane: HTMLElement, span: number): boolean => pane.scrollTop <= Math.max(0, pane.scrollHeight - span - pane.clientHeight) + 1;

/** What follows a chat's end: what grows in it (`list`), and letting go of
 *  the end with what's in sight held where it is (`leaveEnd`). */
export interface EndFollower {
  list: (el: HTMLElement | null) => void;
  leaveEnd: () => void;
}

/** The room held for a turn: the least there is under your last message
 *  (`least`), where it ended at the last fit from the list's top (`end`),
 *  and what it was measured from. */
interface Room {
  turn: number;
  from: string | null;
  anchored: boolean;
  least: number;
  end: number;
}
const NO_ROOM: Room = { turn: -1, from: null, anchored: false, least: 0, end: 0 };

/** The room a chat holds for its turn, so nothing in sight moves while the
 *  agent works. A spacer at the end of the list makes what's under your
 *  last message (`from`) up to the most there has been, and at least to
 *  room for an answer: the answer writes into room already there, and
 *  nothing giving way to it shortens the chat. Once the turn outgrows that
 *  room, it grows below what you're reading: the chat leaves its end
 *  (`follower`) and keeps what's in sight. A turn is held while it runs
 *  (`running`) and after, until letting go of its room moves nothing. What
 *  you write meanwhile takes up the room still held.
 *
 *  `list` is what holds the messages, `spacer` the last thing in it,
 *  rendered while `held`; `fit` measures again, before anything follows
 *  the end. */
export function useTurnSlot(running: boolean, from: string | null, follower: EndFollower) {
  const [kept, setKept] = useState(running);
  const [was, setWas] = useState(running);
  const [turn, setTurn] = useState(0);
  if (running !== was) {
    setWas(running);
    if (running) setTurn((n) => n + 1);
  }
  if (running && !kept) setKept(true);
  const now = useRef({ turn, running, from, follower });
  now.current = { turn, running, from, follower };
  const box = useRef<HTMLElement | null>(null);
  const pad = useRef<HTMLElement | null>(null);
  const room = useRef<Room>(NO_ROOM);

  const letGo = useCallback(() => {
    const el = pad.current;
    const list = box.current;
    const pane = list?.parentElement;
    if (el && list && pane && !now.current.running && freeToGo(pane, spanOf(el, list))) setKept(false);
  }, []);

  const fit = useCallback(() => {
    const list = box.current;
    const el = pad.current;
    if (!list || !el) return;
    const pane = list.parentElement ?? list;
    const top = list.getBoundingClientRect().top;
    const { turn, running, from } = now.current;
    const r = room.current;
    const start = from ? rowFor(pane, from) : null;
    const base = (start?.getBoundingClientRect().bottom ?? top) - top;
    const tail = el.getBoundingClientRect().top - top - base;
    const fresh = r.turn !== turn || r.from !== from || (!r.anchored && !!start);
    const least = fresh ? Math.max(reserveFloor(pane.clientHeight), r.end - base) : r.least;
    const next = roomOf(least, tail);
    if (running && !fresh && next.least > least) now.current.follower.leaveEnd();
    room.current = { turn, from, anchored: !!start, least: next.least, end: base + next.least };
    el.style.height = `${next.pad}px`;
    if (!running) letGo();
  }, [letGo]);

  const watching = useRef<(() => void) | null>(null);
  const list = useCallback(
    (el: HTMLElement | null) => {
      watching.current?.();
      watching.current = null;
      box.current = el;
      const pane = el?.parentElement;
      // Watched before what follows the end, so the room is fitted first.
      const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
      if (el) observer?.observe(el);
      pane?.addEventListener("scroll", letGo, { passive: true });
      watching.current = () => {
        observer?.disconnect();
        pane?.removeEventListener("scroll", letGo);
      };
      now.current.follower.list(el);
    },
    [fit, letGo],
  );

  const spacer = useCallback(
    (el: HTMLElement | null) => {
      pad.current = el;
      if (el) fit();
      else room.current = NO_ROOM;
    },
    [fit],
  );

  useEffect(() => {
    if (!running) letGo();
  }, [running, letGo]);
  useEffect(() => () => watching.current?.(), []);

  return { list, spacer, fit, held: running || kept };
}
