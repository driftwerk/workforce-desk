import { useRef, useState } from "react";
import type { VoiceStatus } from "../voice/api";
import type { FaceEvent } from "./api";
import { moodNow, type Mood } from "./mood";
import type { Senses } from "./motion";
import { mouthAt, sounding, withRun, type Run } from "./speech";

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

/** Whether a spoken conversation is going on: a cloud session open, speech
 *  being heard, said or answered, or a DM holding the microphone. */
export const inConversation = (status: VoiceStatus, thinking: boolean): boolean =>
  thinking ||
  status.state === "live" ||
  status.state === "heard-name" ||
  status.state === "speaking" ||
  status.state === "transcribing" ||
  (status.state === "listening" && status.conversation !== null);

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

/** A face's senses, read at each moment from what `heard` holds then and
 *  the conversation `around` says is going on. */
export const useSenses = (heard: { readonly current: Heard }, around: () => Around): ((now: number) => Senses) => {
  const latest = useRef(around);
  latest.current = around;
  const [senses] = useState(() => {
    const sense = sensing();
    return (now: number) => sense(heard.current, latest.current(), now);
  });
  return senses;
};
