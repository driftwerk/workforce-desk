import { useEffect, useRef } from "react";
import { MOST_STEP_MS, still, step, type Pose, type Senses } from "./motion";

/** How often a face moves while nothing is going on: enough to breathe,
 *  blink and glance. */
const IDLE_FRAME_MS = 50;

const idle = (s: Senses): boolean => !s.engaged && !s.speaking && !s.hearing;

/** Moves a face by what `senses` says it takes in at each moment (ms since
 *  the epoch), handing each pose to `show` with the ms since the last;
 *  every frame while there's something to follow, less often while idle. */
export const useMotion = (senses: (now: number) => Senses, show: (pose: Pose, dt: number) => void): void => {
  const latest = useRef({ senses, show });
  latest.current = { senses, show };
  useEffect(() => {
    let motion = still(Date.now());
    let frame = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const s = latest.current.senses(Date.now());
      if (idle(s) && s.now - motion.now < IDLE_FRAME_MS) return;
      const was = motion.now;
      motion = step(motion, s, Math.random);
      latest.current.show(motion.pose, Math.min(motion.now - was, MOST_STEP_MS));
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
};
