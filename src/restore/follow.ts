import { useCallback, useEffect, useRef, useState } from "react";
import type { Anchor } from "../shell/ui";

/** Within this of the newest message counts as at it. */
export const AT_NEWEST_PX = 80;
/** How long after the last scroll a place is kept. */
export const SETTLE_MS = 250;
/** How far up you scroll to leave the newest message while it grows. */
const LEAVE_PX = 4;
/** Slack for a fractional scrollTop: this near the end of the scrolling is
 *  at it. */
const AT_MAX_PX = 1;
/** How long after a wheel, a key or a finger the scrolling is still the
 *  person's: a fling's momentum outlasts the touch. */
const GESTURE_MS = 800;

/** Keys that scroll a pane up, and down. */
const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);
const DOWN_KEYS = new Set(["ArrowDown", "PageDown", "End"]);

/** Where a chat was read to, kept by its view and put back when it opens. */
export interface Place {
  anchor: Anchor | null;
  save: (anchor: Anchor | null) => void;
}

/** The first message in sight in `pane` and how far its top is from the
 *  pane's, wherever the pane is scrolled. */
const firstInSight = (pane: HTMLElement): Anchor | null => {
  const top = pane.getBoundingClientRect().top;
  for (const el of pane.querySelectorAll<HTMLElement>("[data-message-id]")) {
    const r = el.getBoundingClientRect();
    if (r.bottom > top) return { id: el.dataset.messageId!, offset: Math.round(r.top - top) };
  }
  return null;
};

/** The row of message `id` in `pane`. */
const messageRow = (pane: HTMLElement, id: string): HTMLElement | null =>
  pane.querySelector<HTMLElement>(`[data-message-id="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, "\\$&")}"]`);

/** The newest message shown in `pane`. */
const lastMessage = (pane: HTMLElement): string | null => {
  const rows = pane.querySelectorAll<HTMLElement>("[data-message-id]");
  return rows[rows.length - 1]?.dataset.messageId ?? null;
};

/** How far `pane` is from the end of its scrolling. */
const fromEnd = (pane: HTMLElement): number => pane.scrollHeight - pane.scrollTop - pane.clientHeight;

/** Whether `pane` is at (or within reach of) its newest message. */
const nearEnd = (pane: HTMLElement): boolean => fromEnd(pane) <= AT_NEWEST_PX;

/** The pane's own bottom padding: below the end of what's in it. */
export const padBelow = (pane: HTMLElement): number => Number.parseFloat(getComputedStyle(pane).paddingBottom) || 0;

/** Whether the end of what's in `pane` is in sight: its last line above the
 *  pane's bottom, its bottom padding (`pad`) aside. */
export const endInView = (pane: HTMLElement, pad = padBelow(pane)): boolean => fromEnd(pane) <= pad + AT_MAX_PX;

/** The field in `pane` being filled in, if any. */
const fieldIn = (pane: HTMLElement): HTMLElement | null => {
  const at = document.activeElement;
  return at instanceof HTMLElement && pane.contains(at) && at.matches(":is(input, select, textarea):enabled") ? at : null;
};

/** Whether a key pressed on `target` is typing rather than scrolling. */
const typingIn = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches("input, select, textarea"));

/** A chat that follows its newest message while you're at it, and stays
 *  where you put it once you scroll away. At the end, anything that grows
 *  keeps it there: a message, a streamed word, a card, an image or chart
 *  drawing late, the window or the composer resizing. Only you leave the
 *  end, by scrolling up with the wheel, a finger, the keys or the
 *  scrollbar; what grows, shrinks or scrolls by itself never counts as
 *  you. Back at the end, or sent there (`toLatest`), it follows again.
 *
 *  Scrolled up, the message you're reading keeps its place through any
 *  change of height above or below it. Held at the very end anyway (a
 *  kept place with little after it), it follows what's said next.
 *  Nothing but you moves it, so the webview's own scroll anchoring is off
 *  for it in CSS. With `fields` (a phone, whose keyboard takes room), a
 *  field in it being filled in stays in view and is never moved from.
 *
 *  `place` is where you were reading, put back when the chat opens once
 *  that message is shown: until `settled` (the conversation read), a place
 *  not shown yet is waited for; after, the chat opens at its end. While
 *  not `live` (an older stretch shown), its end isn't the newest and
 *  isn't followed. */
export function useFollowLatest({
  place = null,
  settled = true,
  live = true,
  fields = false,
}: { place?: Place | null; settled?: boolean; live?: boolean; fields?: boolean } = {}) {
  const node = useRef<HTMLElement | null>(null);
  const atEnd = useRef(true);
  const held = useRef<Anchor | null>(null);
  // The newest message when what's held was taken: one after it is new.
  const tail = useRef<string | null>(null);
  const waiting = useRef<Anchor | null>(place?.anchor ?? null);
  // What Desk set scrollTop to last: a scroll event at it is Desk's own.
  const ours = useRef<number | null>(null);
  // Where the pane was and how tall it and what's in it were when last
  // seen: a scroll with the same sizes was made, not caused by a change.
  const last = useRef({ top: 0, height: 0, client: 0 });
  // Your hand on it: the scrollbar held, a press in what's in it (a
  // selection dragged past its edge scrolls it), until when the scrolling
  // is still yours, and until when it's yours going up.
  const hand = useRef({ dragging: false, pressed: false, until: 0, upUntil: 0 });
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Away from the newest message and its end out of sight: what Jump to
  // latest shows for.
  const [away, setAway] = useState(false);
  const pad = useRef(0);
  const now = useRef({ settled, live, fields });
  now.current = { settled, live, fields };

  // What `away` was set to last: set again only when it changes, so a
  // streamed word draws nothing more.
  const shown = useRef(false);
  const measure = useCallback(() => {
    const el = node.current;
    const is = !!el && !atEnd.current && !endInView(el, pad.current);
    if (is === shown.current) return;
    shown.current = is;
    setAway(is);
  }, []);
  const see = (el: HTMLElement) => {
    last.current = { top: Math.min(el.scrollTop, el.scrollHeight - el.clientHeight), height: el.scrollHeight, client: el.clientHeight };
  };
  const write = (el: HTMLElement, top: number) => {
    const was = el.scrollTop;
    el.scrollTop = top;
    if (el.scrollTop !== was) ours.current = el.scrollTop;
  };
  const yours = () => hand.current.dragging || hand.current.pressed || Date.now() < hand.current.until;
  const field = (el: HTMLElement) => (now.current.fields ? fieldIn(el) : null);

  const keep = useCallback(
    (force = false) => {
      const el = node.current;
      if (!el) return;
      clearTimeout(retry.current);
      if (waiting.current) {
        if (messageRow(el, waiting.current.id)) {
          held.current = waiting.current;
          tail.current = lastMessage(el);
          atEnd.current = false;
          waiting.current = null;
        } else if (now.current.settled) waiting.current = null;
      }
      const was = last.current;
      // How far you've scrolled since last heard, from where the webview
      // would have kept you: kept, and left for the scroll still to come
      // to judge.
      const moved = !force && yours() ? el.scrollTop - Math.min(was.top, el.scrollHeight - el.clientHeight) : 0;
      // Held at the very end, what's said next is followed.
      if (!atEnd.current && held.current && now.current.live && was.top >= was.height - was.client - AT_MAX_PX && lastMessage(el) !== tail.current) {
        atEnd.current = true;
        held.current = null;
        place?.save(null);
      }
      if (!atEnd.current && held.current) {
        const row = messageRow(el, held.current.id);
        // Its message gone (a kept copy took its place, under another id):
        // what's in sight now is held from here on.
        if (!row) held.current = firstInSight(el);
        else {
          const h = { ...held.current, offset: held.current.offset - moved };
          const off = row.getBoundingClientRect().top - el.getBoundingClientRect().top - h.offset;
          if (Math.abs(off) >= 1) write(el, el.scrollTop + off);
          if (!moved || ours.current === el.scrollTop) held.current = h;
        }
      } else if (atEnd.current && now.current.live && moved >= 0 && (force || !field(el))) {
        const h = hand.current;
        const wait = Math.max(h.dragging ? GESTURE_MS : 0, h.upUntil - Date.now());
        // Your hand going up isn't fought: the end is followed again if
        // it didn't take you anywhere.
        if (!force && wait > 0) retry.current = setTimeout(() => keep(), wait);
        else write(el, el.scrollHeight);
      }
      if (!moved || ours.current === el.scrollTop) see(el);
      measure();
    },
    [measure, place],
  );

  /** Goes to the newest message, and follows it from there. */
  const toLatest = useCallback(() => {
    atEnd.current = true;
    held.current = null;
    waiting.current = null;
    hand.current.upUntil = 0;
    keep(true);
    place?.save(null);
  }, [keep, place]);

  /** Shows message `id` `offset` below the top, and holds it there. */
  const showAt = useCallback(
    (id: string, offset = 24) => {
      atEnd.current = false;
      held.current = { id, offset };
      tail.current = node.current && lastMessage(node.current);
      waiting.current = null;
      keep();
    },
    [keep],
  );

  const off = useRef<(() => void) | null>(null);
  const pane = useCallback(
    (el: HTMLElement | null) => {
      off.current?.();
      off.current = null;
      node.current = el;
      if (!el) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const save = () => {
        timer = undefined;
        place?.save(atEnd.current ? null : held.current);
      };
      const onScroll = () => {
        if (ours.current !== null && Math.abs(el.scrollTop - ours.current) <= 1) {
          ours.current = null;
          see(el);
          return;
        }
        ours.current = null;
        const was = last.current;
        // Moved by what's in it or the pane changing size, not by you:
        // what's followed or held is put back.
        if (!yours() && (el.scrollHeight !== was.height || el.clientHeight !== was.client)) return keep();
        // Yours: where you are now is where to stay. Any scroll up leaves
        // the newest message, however near it and however slowly; back
        // within reach, you're at it again, and at the very end whichever
        // way you came.
        waiting.current = null;
        const h = hand.current;
        const goingUp = Date.now() < h.upUntil;
        // A fling goes on scrolling after the finger lifts: still yours.
        if (yours()) h.until = Date.now() + GESTURE_MS;
        const up = el.scrollTop < was.top - (goingUp ? 0 : LEAVE_PX);
        atEnd.current = fromEnd(el) <= AT_MAX_PX || (!up && nearEnd(el));
        if (atEnd.current) h.upUntil = 0;
        held.current = atEnd.current ? null : firstInSight(el);
        tail.current = lastMessage(el);
        see(el);
        measure();
        clearTimeout(timer);
        timer = setTimeout(save, SETTLE_MS);
      };
      const gesture = (up: boolean) => {
        const h = hand.current;
        h.until = Date.now() + GESTURE_MS;
        if (up) h.upUntil = h.until;
      };
      const onWheel = (e: WheelEvent) => gesture(e.deltaY < 0);
      // Keys scroll the pane when nothing else has the focus, or something
      // in it does.
      const onKey = (e: KeyboardEvent) => {
        const at = e.target;
        if (typingIn(at) || (at instanceof Node && at !== document.body && !el.contains(at))) return;
        if (UP_KEYS.has(e.key) || (e.key === " " && e.shiftKey)) gesture(true);
        else if (DOWN_KEYS.has(e.key) || e.key === " ") gesture(false);
      };
      // Which way a finger goes is told by the scroll it makes.
      const onTouch = () => gesture(true);
      // The scrollbar is the pane's own: a press on the pane itself, not on
      // what's in it, held until it's let go.
      const onPress = (e: PointerEvent) => {
        const h = hand.current;
        if (e.target !== el) return void (h.pressed = true);
        h.dragging = true;
        gesture(true);
      };
      const onRelease = (e: PointerEvent) => {
        const h = hand.current;
        if (!(h.dragging || h.pressed) || (e.type === "pointermove" && e.buttons !== 0)) return;
        if (h.dragging) gesture(false);
        h.dragging = h.pressed = false;
      };
      pad.current = padBelow(el);
      // The pane itself resizing: the window, the composer or its queue,
      // or the keyboard taking room.
      const ro =
        typeof ResizeObserver === "undefined"
          ? null
          : new ResizeObserver(() => {
              pad.current = padBelow(el);
              field(el)?.scrollIntoView({ block: "nearest" });
              keep();
            });
      ro?.observe(el);
      const passive = { passive: true };
      const on: [EventTarget, string, EventListener][] = [
        [el, "scroll", onScroll],
        [el, "wheel", onWheel as EventListener],
        [el, "touchstart", onTouch],
        [el, "touchmove", onTouch],
        [el, "touchend", onTouch],
        [el, "touchcancel", onTouch],
        [el, "pointerdown", onPress as EventListener],
        [globalThis, "keydown", onKey as EventListener],
        [globalThis, "pointerup", onRelease as EventListener],
        [globalThis, "pointercancel", onRelease as EventListener],
        [globalThis, "pointermove", onRelease as EventListener],
      ];
      for (const [target, type, listener] of on) target.addEventListener(type, listener, passive);
      off.current = () => {
        // A place not saved yet is saved as the pane goes (another tab).
        if (timer !== undefined) {
          clearTimeout(timer);
          save();
        }
        clearTimeout(retry.current);
        ro?.disconnect();
        for (const [target, type, listener] of on) target.removeEventListener(type, listener);
      };
      keep();
    },
    [keep, measure, place],
  );
  useEffect(() => () => off.current?.(), []);

  /** What grows inside the pane, watched for heights no render changed. */
  const observer = useRef<ResizeObserver | null>(null);
  const list = useCallback(
    (el: HTMLElement | null) => {
      observer.current?.disconnect();
      observer.current = null;
      if (!el || typeof ResizeObserver === "undefined") return;
      observer.current = new ResizeObserver(() => keep());
      observer.current.observe(el);
    },
    [keep],
  );
  useEffect(() => () => observer.current?.disconnect(), []);

  /** Whether the pane follows its newest message: you're at it. Read
   *  during a render, it's what you've seen so far. */
  const following = useCallback(() => atEnd.current, []);

  return { pane, list, keep, toLatest, showAt, away, following };
}
