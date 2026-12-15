import { useId, useState } from "react";
import { draw, EYES, RESTING_MOUTH, type Drawn, type Part } from "./draw";
import type { Senses } from "./motion";
import { useMotion } from "./useMotion";
import "../styles/face.css";

type Parts = Partial<Record<Part | "mouth" | "clip" | "teeth", SVGElement>>;

const paint = (parts: Parts, d: Drawn): void => {
  for (const [part, transform] of Object.entries(d.moves)) parts[part as Part]?.setAttribute("transform", transform);
  parts.mouth?.setAttribute("d", d.mouth);
  parts.clip?.setAttribute("d", d.mouth);
  parts.teeth?.setAttribute("opacity", d.teeth);
};

/** The drawing's parts as they're mounted, each found through a ref made
 *  once. */
const useParts = (): { parts: Parts; at: (key: keyof Parts) => (el: SVGElement | null) => void } => {
  const [found] = useState(() => {
    const parts: Parts = {};
    const refs = new Map<keyof Parts, (el: SVGElement | null) => void>();
    const at = (key: keyof Parts) => {
      const known = refs.get(key);
      if (known) return known;
      const ref = (el: SVGElement | null) => {
        parts[key] = el ?? undefined;
      };
      refs.set(key, ref);
      return ref;
    };
    return { parts, at };
  });
  return found;
};

/** Desk's own face, drawn, moved every frame by what `senses` says it takes
 *  in then (ms since the epoch). */
export function Rig({ senses, className }: { senses: (now: number) => Senses; className: string }) {
  const clip = `face-mouth-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const { parts, at } = useParts();
  useMotion(senses, (pose) => paint(parts, draw(pose)));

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
