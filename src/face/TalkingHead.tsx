import { useEffect, useId, useRef } from "react";
import { subscribe } from "../platform";
import { useSettings } from "../settings/store";
import type { VoiceStatus } from "../voice/api";
import { useVoiceStore } from "../voice/store";
import { onFace, showFace, type FaceEvent } from "./api";
import { draw, EYES, type Drawn, type Part } from "./draw";
import { moodNow, moodOf, type Mood } from "./mood";
import { still, step, type Senses } from "./motion";
import { mouthAt, sounding, withRun, type Run } from "./speech";
import "../styles/face.css";

/** How far ahead of the speech heard the mouth is read: what it takes the
 *  mouth to move there. */
const LEAD_MS = 30;

/** Whether a spoken conversation is going on: a cloud session open, speech
 *  being heard, said or answered, or a DM holding the microphone. */
export const inConversation = (status: VoiceStatus, thinking: boolean): boolean =>
  thinking ||
  status.state === "live" ||
  status.state === "heard-name" ||
  status.state === "speaking" ||
  status.state === "transcribing" ||
  (status.state === "listening" && status.conversation !== null);

/** What the face has been told, as it stands. */
export interface Heard {
  runs: Run[];
  hearing: boolean;
  level: number;
  hushedAt: number | null;
}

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

/** The mouth at rest, as the face is drawn before it first moves. */
export const RESTING_MOUTH = draw(still(0).pose).mouth;

type Parts = Partial<Record<Part | "mouth" | "clip" | "teeth", SVGElement>>;

const paint = (parts: Parts, d: Drawn): void => {
  for (const [part, transform] of Object.entries(d.moves)) parts[part as Part]?.setAttribute("transform", transform);
  parts.mouth?.setAttribute("d", d.mouth);
  parts.clip?.setAttribute("d", d.mouth);
  parts.teeth?.setAttribute("opacity", d.teeth);
};

function Head() {
  const clip = `face-mouth-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const parts = useRef<Parts>({});
  const at = (key: keyof Parts) => (el: SVGElement | null) => {
    parts.current[key] = el ?? undefined;
  };

  useEffect(() => {
    let heard: Heard = { runs: [], hearing: false, level: 0, hushedAt: null };
    let reply: { text: string | null; mood: Mood } = { text: null, mood: "neutral" };
    let lastSpoke = -Infinity;
    let motion = still(Date.now());
    let frame = 0;
    const stop = subscribe(onFace((e) => (heard = told(heard, e, Date.now()))));
    const tick = () => {
      const now = Date.now();
      const voice = useVoiceStore.getState();
      if (voice.reply !== reply.text) reply = { text: voice.reply, mood: moodOf(voice.reply ?? "") };
      const speaking = sounding(heard.runs, now);
      if (speaking) lastSpoke = now;
      const senses: Senses = {
        now,
        mouth: mouthAt(heard.runs, now + LEAD_MS),
        speaking,
        hearing: heard.hearing,
        level: heard.level,
        engaged: inConversation(voice.status, voice.thinking),
        mood: moodNow({ thinking: voice.thinking, reply: reply.mood, speaking, lastSpoke, now }),
        hushedAt: heard.hushedAt,
      };
      motion = step(motion, senses, Math.random);
      paint(parts.current, draw(motion.pose));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  }, []);

  return (
    <div className="talking-head" aria-hidden="true">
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

/** A face that says what agents say aloud, lip-synced to their voices, and
 *  listens while the person speaks: on while Settings › Voice has it and
 *  voice is on. */
export function TalkingHead() {
  const on = useSettings((s) => s.talkingHead);
  const loaded = useSettings((s) => s.loaded);
  const voiceOn = useVoiceStore((s) => s.status.state !== "off");
  useEffect(() => {
    if (loaded) void showFace(on).catch(() => undefined);
  }, [on, loaded]);
  return on && voiceOn ? <Head /> : null;
}
