import { useCallback, useEffect, useRef, useState } from "react";
import { reserveFloor, reserveOf } from "../chat/activity";
import { messageRow } from "./scroll";

/** Whether `el` is out of sight in `pane`. */
const outOfSight = (el: HTMLElement, pane: HTMLElement): boolean => {
  const r = el.getBoundingClientRect();
  const p = pane.getBoundingClientRect();
  return r.top >= p.bottom || r.bottom <= p.top;
};

/** The room a chat holds for its turn: everything after your last message
 *  (`from`, the row it's measured from), made up to the tallest it has been
 *  by a spacer at the end of the list, so the list never gets shorter while
 *  the turn is held and the answer writes into room already there. A turn
 *  is held while it runs (`running`) and after, until its room is out of
 *  sight: then it lets go without anyone seeing. The next turn to start
 *  starts a new room; your message becoming the hub's copy doesn't.
 *
 *  `list` is what holds the messages, its spacer `spacer`, rendered while
 *  `held`; `fit` measures again, before anything follows the end. */
export function useTurnSlot(running: boolean, from: string | null) {
  const [kept, setKept] = useState(running);
  const [was, setWas] = useState(running);
  const [turn, setTurn] = useState(0);
  if (running !== was) {
    setWas(running);
    if (running) setTurn((n) => n + 1);
  }
  if (running && !kept) setKept(true);
  const turnNow = useRef(turn);
  turnNow.current = turn;
  const runningNow = useRef(running);
  runningNow.current = running;
  const fromNow = useRef(from);
  fromNow.current = from;
  const box = useRef<HTMLElement | null>(null);
  const pad = useRef<HTMLElement | null>(null);
  const room = useRef<{ turn: number; reserved: number }>({ turn: -1, reserved: 0 });

  const fit = useCallback(() => {
    const list = box.current;
    const el = pad.current;
    if (!list || !el) return;
    const pane = list.parentElement ?? list;
    const start = fromNow.current ? messageRow(pane, fromNow.current) : null;
    const top = start ? (start.closest<HTMLElement>(".room-msg") ?? start).getBoundingClientRect().bottom : list.getBoundingClientRect().top;
    const tail = Math.max(0, el.getBoundingClientRect().top - top);
    if (room.current.turn !== turnNow.current || !room.current.reserved) room.current = { turn: turnNow.current, reserved: reserveFloor(pane.clientHeight) };
    const next = reserveOf(room.current.reserved, tail);
    room.current.reserved = next.reserved;
    el.style.height = `${next.pad}px`;
  }, []);

  const letGo = useCallback(() => {
    const el = pad.current;
    const pane = el?.parentElement?.parentElement;
    if (el && pane && !runningNow.current && outOfSight(el, pane)) setKept(false);
  }, []);

  const observer = useRef<ResizeObserver | null>(null);
  const list = useCallback(
    (el: HTMLElement | null) => {
      observer.current?.disconnect();
      observer.current = null;
      box.current = el;
      if (!el || typeof ResizeObserver === "undefined") return;
      observer.current = new ResizeObserver(fit);
      observer.current.observe(el);
    },
    [fit],
  );

  const sight = useRef<IntersectionObserver | null>(null);
  const spacer = useCallback(
    (el: HTMLElement | null) => {
      sight.current?.disconnect();
      sight.current = null;
      pad.current = el;
      if (!el) {
        room.current = { turn: -1, reserved: 0 };
        return;
      }
      fit();
      if (typeof IntersectionObserver === "undefined") return;
      sight.current = new IntersectionObserver(letGo, { root: el.parentElement?.parentElement ?? null });
      sight.current.observe(el);
    },
    [fit, letGo],
  );

  useEffect(() => {
    if (!running) letGo();
  }, [running, letGo]);
  useEffect(
    () => () => {
      observer.current?.disconnect();
      sight.current?.disconnect();
    },
    [],
  );

  return { list, spacer, fit, held: running || kept };
}
