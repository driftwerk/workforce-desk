import { useEffect, useId, useRef } from "react";
import type { FaceEvent } from "./api";
import { draw, EYES, type Drawn, type Part } from "./draw";
import { moodNow, type Mood } from "./mood";
import { still, step, type Pose, type Senses } from "./motion";
import { mouthAt, sounding, withRun, type Run } from "./speech";
import "../styles/face.css";

/** How far ahead of the speech heard the mouth is read: what it takes the
 *  mouth to move there. */
const LEAD_MS = 30;

/** What the face has been told, as it stands. */
export interface Heard {
  runs: Run[];
  hearing: boolean;
  level: number;
  hushedAt: number | null;
}

export const NOTHING_HEARD: Heard = { runs: [], hearing: false, level: 0, hushedAt: null };

export const told = (h: Heard, e: FaceEvent, now: number): Heard => {
  switch (e.kind) {
    case "speak":
      return { ...h, runs: withRun(h.runs, e, now) };
    case "hush":
      return { ...h, runs: [], hushedAt: now };
    case "hearing":
      return { ...h, hearing: e.speaking, level: 0 };
    case "level":
      return { ...h, level: e.level };
  }
};

/** The conversation around the face: whether one is going on, whether an
 *  agent is working on what was asked, and how its latest reply reads. */
export interface Around {
  engaged: boolean;
  thinking: boolean;
  reply: Mood;
}

/** What the face takes in at `now`, from what it has been told and the
 *  conversation around it; it remembers when speech was last heard, for
 *  the reply's mood to linger. */
export const sensing = (): ((heard: Heard, around: Around, now: number) => Senses) => {
  let lastSpoke = -Infinity;
  return (heard, { engaged, thinking, reply }, now) => {
    const speaking = sounding(heard.runs, now);
    if (speaking) lastSpoke = now;
    return {
      now,
      mouth: mouthAt(heard.runs, now + LEAD_MS),
      speaking,
      hearing: heard.hearing,
      level: heard.level,
      engaged,
      mood: moodNow({ thinking, reply, speaking, lastSpoke, now }),
      hushedAt: heard.hushedAt,
    };
  };
};

/** The mouth at rest, as the face is drawn before it first moves. */
export const RESTING_MOUTH = draw(still(0).pose).mouth;

type Parts = Partial<Record<Part | "mouth" | "clip" | "teeth", SVGElement>>;

const paint = (parts: Parts, d: Drawn): void => {
  for (const [part, transform] of Object.entries(d.moves)) parts[part as Part]?.setAttribute("transform", transform);
  parts.mouth?.setAttribute("d", d.mouth);
  parts.clip?.setAttribute("d", d.mouth);
  parts.teeth?.setAttribute("opacity", d.teeth);
};

/** Moves a face every frame by what `senses` says it takes in then (ms
 *  since the epoch), handing each pose to `show`. */
export const useMotion = (senses: (now: number) => Senses, show: (pose: Pose, dt: number) => void): void => {
  const latest = useRef({ senses, show });
  latest.current = { senses, show };
  useEffect(() => {
    let motion = still(Date.now());
    let frame = 0;
    const tick = () => {
      const was = motion.now;
      motion = step(motion, latest.current.senses(Date.now()), Math.random);
      latest.current.show(motion.pose, motion.now - was);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
};

/** Desk's own face, drawn, moved every frame by what `senses` says it takes
 *  in then (ms since the epoch). */
export function Rig({ senses, className }: { senses: (now: number) => Senses; className: string }) {
  const clip = `face-mouth-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const parts = useRef<Parts>({});
  const at = (key: keyof Parts) => (el: SVGElement | null) => {
    parts.current[key] = el ?? undefined;
  };
  useMotion(senses, (pose) => paint(parts.current, draw(pose)));

  return (
    <div className={`face ${className}`} aria-hidden="true">
      <svg viewBox="0 0 200 230">
        <defs>
          <clipPath id={clip}>
            <path ref={at("clip")} d={RESTING_MOUTH} />
          </clipPath>
        </defs>
        <g ref={at("body")}>
          <path className="face-shirt" d="M24 232 C30 196 62 184 100 184 C138 184 170 196 176 232 Z" />
          <rect className="face-skin" x="86" y="160" width="28" height="32" rx="10" />
        </g>
        <g ref={at("head")}>
          <ellipse className="face-skin" cx="42" cy="122" rx="9" ry="14" />
          <ellipse className="face-skin" cx="158" cy="122" rx="9" ry="14" />
          <ellipse className="face-skin" cx="100" cy="118" rx="58" ry="64" />
          <path className="face-hair" d="M44 102 C40 58 70 40 104 42 C140 44 164 64 156 102 C150 80 138 66 118 63 C96 71 70 67 56 73 C50 81 46 90 44 102 Z" />
          <g ref={at("features")}>
            {(["Left", "Right"] as const).map((side) => {
              const [x, y] = side === "Left" ? EYES.left : EYES.right;
              return (
                <g key={side} ref={at(`eye${side}`)}>
                  <ellipse className="face-eye" cx={x} cy={y} rx="12" ry="10" />
                  <g ref={at(`pupil${side}`)}>
                    <circle className="face-pupil" cx={x} cy={y} r="5.5" />
                    <circle className="face-glint" cx={x + 2} cy={y - 2} r="1.6" />
                  </g>
                </g>
              );
            })}
            <path ref={at("browLeft")} className="face-line" d="M62 90 Q74 83 86 88" />
            <path ref={at("browRight")} className="face-line" d="M114 88 Q126 83 138 90" />
            <path className="face-nose" d="M100 116 Q95 130 102 132" />
            <path ref={at("mouth")} className="face-mouth" d={RESTING_MOUTH} />
            <rect ref={at("teeth")} className="face-teeth" x="74" y="140" width="52" height="11" clipPath={`url(#${clip})`} opacity="0" />
          </g>
        </g>
      </svg>
    </div>
  );
}
