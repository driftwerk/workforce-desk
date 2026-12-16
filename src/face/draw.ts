import { clamp, still, type Pose } from "./motion";

/** The face's centre line, and where its eyes and brows turn. */
const CX = 100;
export const EYES = { left: [74, 112], right: [126, 112] } as const;
const BROWS = { left: [74, 88], right: [126, 88] } as const;

export type Part = "body" | "head" | "features" | "eyeLeft" | "eyeRight" | "pupilLeft" | "pupilRight" | "browLeft" | "browRight";

/** The SVG attributes that draw a pose: each part's transform, the lips'
 *  outline and how much of the teeth shows. */
export interface Drawn {
  moves: Record<Part, string>;
  mouth: string;
  teeth: string;
}

const n = (x: number): string => (Math.round(x * 10) / 10).toString();

const about = ([x, y]: readonly [number, number], transform: string): string => `translate(${x} ${y}) ${transform} translate(${-x} ${-y})`;

/** The lips' outline: as wide as `wide` spreads them, as open as `open`,
 *  the corners up for a smile and down for a frown. */
export const mouthPath = (open: number, wide: number, smile: number): string => {
  const half = 21 * (1 + 0.3 * wide - 0.15 * open);
  const corner = 152 - 7 * smile;
  const top = 148.5 - 7 * open + smile;
  const bottom = 153.5 + 32 * open + 5 * smile;
  return `M ${n(CX - half)} ${n(corner)} Q ${CX} ${n(top)} ${n(CX + half)} ${n(corner)} Q ${CX} ${n(bottom)} ${n(CX - half)} ${n(corner)} Z`;
};

export const draw = (p: Pose): Drawn => {
  const lid = `scale(1 ${n(Math.max(1 - 0.92 * p.lids, 0.04))})`;
  const pupil = `translate(${n(5 * p.gazeX)} ${n(4 * p.gazeY)})`;
  return {
    moves: {
      body: `translate(0 ${n(1.5 * p.breath)})`,
      head: `translate(${n(0.7 * p.yaw)} ${n(0.6 * p.pitch + 0.8 * p.breath)}) rotate(${n(p.roll)} ${CX} 170)`,
      features: `translate(${n(1.1 * p.yaw)} ${n(0.9 * p.pitch)})`,
      eyeLeft: about(EYES.left, lid),
      eyeRight: about(EYES.right, lid),
      pupilLeft: pupil,
      pupilRight: pupil,
      browLeft: about(BROWS.left, `translate(0 ${n(-7 * p.browLift)}) rotate(${n(-14 * p.browTilt)})`),
      browRight: about(BROWS.right, `translate(0 ${n(-7 * p.browLift)}) rotate(${n(14 * p.browTilt)})`),
    },
    mouth: mouthPath(p.open, p.wide, p.smile),
    teeth: n(clamp(1.3 * p.bite + 0.25 * p.open - 0.1)),
  };
};

export const RESTING_MOUTH = draw(still(0).pose).mouth;
