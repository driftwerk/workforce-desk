import type { Mouth } from "./api";
import type { Mood } from "./mood";

/** Where every part of the face is: the head's turn, nod and tilt in
 *  degrees, the eyes' gaze (-1 to 1 each way), how shut the lids are,
 *  the brows' lift (-1 to 1) and the sorry slant of their inner ends (0–1),
 *  and the mouth's open, wide, bite and smile. */
export interface Pose {
  yaw: number;
  pitch: number;
  roll: number;
  breath: number;
  gazeX: number;
  gazeY: number;
  lids: number;
  browLift: number;
  browTilt: number;
  open: number;
  wide: number;
  bite: number;
  smile: number;
}

/** What the face takes in at a moment (`now`, ms). */
export interface Senses {
  now: number;
  /** The mouth the speech being heard calls for. */
  mouth: Mouth;
  speaking: boolean;
  /** The person is speaking, and how loud they are. */
  hearing: boolean;
  level: number;
  /** A spoken conversation is going on. */
  engaged: boolean;
  mood: Mood;
  /** When speech was last cut off, if ever. */
  hushedAt: number | null;
}

interface Nod {
  start: number;
  size: number;
  times: 1 | 2;
}

export interface Motion {
  pose: Pose;
  now: number;
  blinkAt: number;
  blinkStart: number | null;
  glance: { x: number; y: number; until: number };
  nod: Nod | null;
  nextNod: number;
  heardFor: number;
  loudest: number;
  hearing: boolean;
  cue: number;
  hushedAt: number | null;
}

export type Random = () => number;

export const BLINK_MS = 160;
export const NOD_MS = 520;
/** The longest step taken at once: a longer gap (a hidden window) is one
 *  this long, so nothing jumps. */
export const MOST_STEP_MS = 100;

export const clamp = (x: number, low = 0, high = 1): number => Math.min(Math.max(x, low), high);

const REST_POSE: Pose = {
  yaw: 0,
  pitch: 0,
  roll: 0,
  breath: 0,
  gazeX: 0,
  gazeY: 0,
  lids: 0.1,
  browLift: 0,
  browTilt: 0,
  open: 0,
  wide: 0,
  bite: 0,
  smile: 0.12,
};

export const still = (now: number): Motion => ({
  pose: REST_POSE,
  now,
  blinkAt: now + 1500,
  blinkStart: null,
  glance: { x: 0, y: 0, until: now },
  nod: null,
  nextNod: now,
  heardFor: 0,
  loudest: 0,
  hearing: false,
  cue: -Infinity,
  hushedAt: null,
});

const between = (random: Random, low: number, high: number): number => low + (high - low) * random();

const toward = (from: number, to: number, tau: number, dt: number): number => from + (to - from) * (1 - Math.exp(-dt / tau));

const MOODS: Record<Mood, { lift: number; tilt: number; smile: number; gaze: [number, number] }> = {
  neutral: { lift: 0, tilt: 0, smile: 0.12, gaze: [0, 0] },
  pleased: { lift: 0.35, tilt: 0, smile: 0.7, gaze: [0, 0] },
  thinking: { lift: 0.25, tilt: 0, smile: -0.05, gaze: [-0.45, -0.55] },
  sorry: { lift: -0.05, tilt: 0.85, smile: -0.45, gaze: [0, 0.2] },
};

const blinking = (m: Motion, now: number, random: Random): Pick<Motion, "blinkAt" | "blinkStart"> & { shut: number } => {
  const started = m.blinkStart === null && now >= m.blinkAt ? now : m.blinkStart;
  const blinkAt = started !== m.blinkStart ? now + (random() < 0.15 ? BLINK_MS * 1.6 : between(random, 2200, 5600)) : m.blinkAt;
  const p = started === null ? 1 : (now - started) / BLINK_MS;
  return p >= 1 ? { blinkAt, blinkStart: null, shut: 0 } : { blinkAt, blinkStart: started, shut: Math.sin(Math.PI * p) };
};

/** Where the eyes rest now, and how far they wander from it. */
const gazeFor = (s: Senses): { centre: [number, number]; spread: number; hold: [number, number] } => {
  if (s.engaged && s.hearing) return { centre: [0, 0], spread: 0.06, hold: [1400, 3000] };
  if (s.speaking) return { centre: MOODS[s.mood].gaze, spread: 0.3, hold: [500, 1800] };
  if (s.mood === "thinking") return { centre: MOODS.thinking.gaze, spread: 0.18, hold: [700, 2000] };
  return { centre: [0, 0.05], spread: s.engaged ? 0.15 : 0.4, hold: [700, 2600] };
};

const nodding = (m: Motion, s: Senses, dt: number, random: Random): Pick<Motion, "nod" | "nextNod" | "heardFor" | "loudest"> => {
  const heardFor = s.hearing ? m.heardFor + dt : 0;
  const loudest = s.hearing ? Math.max(m.loudest * Math.exp(-dt / 1500), s.level) : 0;
  const pause = loudest > 0.01 && s.level < loudest * 0.3;
  const midTurn = s.hearing && heardFor > 1200 && s.now >= m.nextNod && pause;
  const turnOver = m.hearing && !s.hearing && random() < 0.7;
  const current = m.nod && s.now - m.nod.start < NOD_MS * m.nod.times ? m.nod : null;
  if (!s.engaged || current || !(midTurn || turnOver)) return { nod: current, nextNod: m.nextNod, heardFor, loudest };
  return {
    nod: { start: s.now, size: between(random, 4, 7.5), times: random() < 0.3 ? 2 : 1 },
    nextNod: s.now + between(random, 1800, 3800),
    heardFor,
    loudest,
  };
};

const nodAngle = (nod: Nod | null, now: number): number =>
  nod ? nod.size * Math.abs(Math.sin((Math.PI * nod.times * (now - nod.start)) / (NOD_MS * nod.times))) : 0;

/** The face at `s.now`, on from `m`, taking in `s`. */
export const step = (m: Motion, s: Senses, random: Random): Motion => {
  const t = s.now;
  const d = Math.min(Math.max(t - m.now, 0), MOST_STEP_MS);
  const blink = blinking(m, t, random);
  const look = gazeFor(s);
  const glance =
    t >= m.glance.until
      ? { x: between(random, -1, 1) * look.spread, y: between(random, -1, 1) * look.spread * 0.6, until: t + between(random, ...look.hold) }
      : m.glance;
  const nods = nodding(m, s, d, random);
  const cue = (!m.hearing && s.hearing && s.engaged) || (s.hushedAt !== null && s.hushedAt !== m.hushedAt) ? t : m.cue;
  const alert = Math.exp(-(t - cue) / 450);
  const listening = s.engaged && s.hearing;
  const mood = MOODS[s.mood];
  const sway = listening ? 0.45 : s.speaking ? 1.2 : 1;
  const p = m.pose;
  const pondering = s.mood === "thinking" && !s.speaking;
  const mouth: Mouth = s.speaking ? s.mouth : [0, 0, 0];
  const target = {
    yaw: sway * (3 * Math.sin(t / 2300) + 1.4 * Math.sin(t / 1270 + 1.7)) + (pondering ? -6 : 0),
    pitch:
      1.2 * Math.sin(t / 3100 + 0.5) +
      (s.speaking ? 3 * p.open : 0) +
      nodAngle(nods.nod, t) -
      2.5 * alert +
      (pondering ? -3 : 0),
    roll: 1.6 * Math.sin(t / 3700 + 2.1) + (listening ? 3 : 0) + (pondering ? -4 : 0),
  };
  const pose: Pose = {
    yaw: toward(p.yaw, target.yaw, 140, d),
    pitch: toward(p.pitch, target.pitch, 70, d),
    roll: toward(p.roll, target.roll, 160, d),
    breath: Math.sin((2 * Math.PI * t) / 4300),
    gazeX: toward(p.gazeX, look.centre[0] + glance.x, 30, d),
    gazeY: toward(p.gazeY, look.centre[1] + glance.y, 30, d),
    lids: Math.max((s.engaged ? 0.08 : 0.2) - 0.12 * alert, blink.shut, 0),
    browLift: toward(p.browLift, mood.lift + (listening ? 0.12 : 0) + 0.45 * alert, 140, d),
    browTilt: toward(p.browTilt, mood.tilt, 350, d),
    open: toward(p.open, mouth[0], mouth[0] > p.open ? 22 : s.speaking ? 55 : 30, d),
    wide: toward(p.wide, mouth[1], 45, d),
    bite: toward(p.bite, mouth[2], 35, d),
    smile: toward(p.smile, mood.smile, 350, d),
  };
  return { ...m, ...nods, pose, now: t, blinkAt: blink.blinkAt, blinkStart: blink.blinkStart, glance, hearing: s.hearing, cue, hushedAt: s.hushedAt };
};
