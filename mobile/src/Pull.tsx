import { useEffect, useRef, useState } from "react";
import type { Refresh } from "./live";

/** How far down, as it shows, the page is pulled before letting go refreshes
 *  it; how far it can be; and where it rests while it does. */
const MARK = 64;
const FURTHEST = 110;
const RESTS_AT = 56;

/** How far a finger goes before it's clear which way. */
const DECIDED = 6;

/** How close to the left edge a touch is the iPhone's own way back. */
const EDGE = 24;

/** The least a refresh shows for, so that it is seen to have happened. */
const SEEN_MS = 500;

/** How far the page follows a finger that went `by`: ever less. */
const followed = (by: number): number => FURTHEST * (1 - Math.exp(-Math.max(0, by) / FURTHEST));

interface Touched {
  x: number;
  y: number;
  isPulling: boolean;
}

/** At the top of a page: reads the page again when it's pulled down from
 *  there, and by a button for who can't pull. Its page is whatever scrolls
 *  it. */
export function Pull({ refresh }: { refresh: Refresh }) {
  const [step, setStep] = useState<"idle" | "refreshing" | "done">("idle");
  const room = useRef<HTMLDivElement>(null);
  const isBusy = useRef(false);

  const open = (height: number, isHeld = false): void => {
    const { style, dataset } = room.current ?? {};
    if (!style || !dataset) return;
    style.height = `${height}px`;
    style.setProperty("--pulled", String(Math.min(1, height / MARK)));
    dataset.held = String(isHeld);
  };

  const go = async (): Promise<void> => {
    if (isBusy.current) return;
    isBusy.current = true;
    setStep("refreshing");
    open(RESTS_AT);
    const [isAllRead] = await Promise.all([refresh(true), new Promise((seen) => setTimeout(seen, SEEN_MS))]);
    isBusy.current = false;
    setStep(isAllRead ? "done" : "idle");
    open(0);
  };
  const latest = useRef(go);
  latest.current = go;

  useEffect(() => {
    const scroller = room.current?.closest<HTMLElement>(".over") ?? room.current?.closest<HTMLElement>(".screen");
    if (!scroller) return;
    let touched: Touched | null = null;
    const letGo = (): void => {
      if (touched?.isPulling) open(0);
      touched = null;
    };
    const began = ({ touches, target }: TouchEvent): void => {
      letGo();
      const { clientX: x, clientY: y } = touches[0]!;
      const isElsewhere = target instanceof Element && target.closest("dialog, input, textarea");
      if (touches.length === 1 && !isBusy.current && scroller.scrollTop <= 0 && x > EDGE && !isElsewhere) touched = { x, y, isPulling: false };
    };
    const moved = (e: TouchEvent): void => {
      if (!touched) return;
      if (e.touches.length !== 1 || scroller.scrollTop > 0) return letGo();
      const { clientX, clientY } = e.touches[0]!;
      const [across, down] = [Math.abs(clientX - touched.x), clientY - touched.y];
      if (!touched.isPulling) {
        if (Math.max(across, Math.abs(down)) < DECIDED) return;
        if (down <= across) return letGo();
        touched.isPulling = true;
      }
      if (e.cancelable) e.preventDefault();
      open(followed(down - DECIDED), true);
    };
    const ended = (e: TouchEvent): void => {
      if (!touched?.isPulling) return letGo();
      const pulled = followed(e.changedTouches[0]!.clientY - touched.y - DECIDED);
      if (pulled < MARK) return letGo();
      touched = null;
      void latest.current();
    };
    scroller.addEventListener("touchstart", began, { passive: true });
    scroller.addEventListener("touchmove", moved, { passive: false });
    scroller.addEventListener("touchend", ended);
    scroller.addEventListener("touchcancel", letGo);
    return () => {
      scroller.removeEventListener("touchstart", began);
      scroller.removeEventListener("touchmove", moved);
      scroller.removeEventListener("touchend", ended);
      scroller.removeEventListener("touchcancel", letGo);
    };
  }, []);

  const isRefreshing = step === "refreshing";
  return (
    <div className="pull" data-refreshing={isRefreshing || undefined}>
      <button type="button" className="button pull-button" aria-busy={isRefreshing} onClick={() => void go()}>
        Refresh
      </button>
      <div ref={room} className="pull-room">
        <svg className="pull-mark" viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" pathLength="100" />
        </svg>
      </div>
      <p className="pull-said" role="status">
        {isRefreshing ? "Refreshing…" : step === "done" ? "Up to date" : ""}
      </p>
    </div>
  );
}
