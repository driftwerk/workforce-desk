import { useChat } from "../chat/store";
import { agentKey } from "../chat/types";
import { invoke, type VoiceSpec } from "../platform";
import { useSettings } from "../settings/store";
import { voiceFor } from "../voice/route";
import { gainAt, soundsUntil, type AlarmTone, type Ringing } from "./alarm";
import { useAlarms } from "./store";

// One alarm sounds at a time: the newest ringing that has yet to sound
// out. Its tone, words or both ring again after a pause until its time is
// up (always once); a newer alarm, a snooze or a dismissal stops it, and an
// older one that still has time left sounds again once a newer is done.

/** The pause between one ring and the next. */
export const PAUSE_MS = 1_500;

/** Plays one ring of an alarm as `ring` at `gain` of full loudness,
 *  answering its length (ms), or null when it can't yet (an agent is
 *  speaking), and stops `ring`, played or still being made. */
export interface Player {
  play: (r: Ringing, ring: number, gain: number) => Promise<number | null>;
  stop: (ring: number) => Promise<void>;
}

/** What one ring of `r` plays: its tone, its words in `voice`, or both. */
export const clipOf = (r: Ringing, voice: VoiceSpec) => ({
  tone: r.sound === "voice" ? null : r.tone,
  say: r.sound === "tone" || !r.say ? null : r.say,
  voice: r.sound === "tone" || !r.say ? null : voice,
});

/** The voice `key`'s agent speaks with. */
const voiceOf = (key: string): VoiceSpec => {
  const { agentVoices, defaultVoice, voiceSpeeds } = useSettings.getState();
  const agent = useChat.getState().roster.find((a) => agentKey(a) === key);
  return agent ? voiceFor(agent, agentVoices, defaultVoice, voiceSpeeds) : defaultVoice;
};

/** Desk's own player: the voice engine, or the speakers while voice is off. */
export const alarmPlayer: Player = {
  play: (r, ring, gain) => invoke<number | null>("voice_alarm", { ring, gain, ...clipOf(r, voiceOf(r.agentKey)) }),
  stop: (ring) => invoke<void>("voice_alarm_stop", { ring }),
};

let lastRing = 0;
/** A ring's number: rising, past those of a page loaded before this one. */
const nextRing = () => (lastRing = Math.max(Date.now(), lastRing + 1));

/** Plays `tone` once, as Settings lets you hear it. */
export const playTone = (tone: AlarmTone): Promise<unknown> =>
  invoke<number | null>("voice_alarm", { ring: nextRing(), tone, say: null, voice: null, gain: 1 });

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((done) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), done()), { once: true });
  });

/** Sounds `r` with `player` as `ring` until its time is up, at least once,
 *  or until `signal` aborts. */
export async function sound(r: Ringing, signal: AbortSignal, player: Player, ring: number, now = Date.now): Promise<void> {
  const until = soundsUntil(r);
  let rang = false;
  do {
    const ms = await player.play(r, ring, gainAt(r, now() - r.at));
    if (signal.aborted) return;
    rang ||= ms !== null;
    await pause((ms ?? 0) + PAUSE_MS, signal);
  } while (!signal.aborted && (now() < until || !rang));
}

const keyOf = (r: Ringing) => `${r.id}@${r.at}`;

/** Keeps the alarm that should be sounding sounding, with `player`, until
 *  the answer is called. */
export function conduct(play: Player = alarmPlayer, now = Date.now): () => void {
  const since = now();
  const started = new Set<string>();
  const done = new Set<string>();
  let current: { key: string; ring: number; abort: AbortController } | null = null;

  // One that rang before Desk last quit shows, but sounds only while it has time left.
  const due = (r: Ringing) => now() < soundsUntil(r) || (!started.has(keyOf(r)) && r.at >= since);

  const next = (): Ringing | undefined => useAlarms.getState().ringing.find((r) => r.sound !== "silent" && !done.has(keyOf(r)) && due(r));

  const forgetGone = () => {
    const ringing = new Set(useAlarms.getState().ringing.map(keyOf));
    for (const seen of [started, done]) for (const key of seen) if (!ringing.has(key)) seen.delete(key);
  };

  const stopCurrent = () => {
    if (!current) return;
    const { abort, ring } = current;
    abort.abort();
    current = null;
    void play.stop(ring).catch(() => undefined);
  };

  const start = (r: Ringing) => {
    const key = keyOf(r);
    const abort = new AbortController();
    started.add(key);
    const ring = nextRing();
    current = { key, ring, abort };
    void sound(r, abort.signal, play, ring, now)
      .catch((e: unknown) => console.warn(`couldn't sound ${r.name}:`, e))
      .finally(() => {
        if (abort.signal.aborted) return;
        done.add(key);
        current = null;
        sync();
      });
  };

  const sync = () => {
    forgetGone();
    const r = next();
    if (current?.key === (r && keyOf(r))) return;
    stopCurrent();
    if (r) start(r);
  };

  const unsubscribe = useAlarms.subscribe(sync);
  sync();
  return () => {
    unsubscribe();
    stopCurrent();
  };
}
