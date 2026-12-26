import { agentKey } from "../chat/types";
import { useDeskJobs, type DeskAnswer, type DeskJob } from "../hub/deskJobs";
import { useSettings } from "../settings/store";
import { setSpeed, speedOf } from "./choices";
import { voiceEngine } from "./engines";
import { asSpeed, FASTEST, SLOWEST, stepped, type Step } from "./speed";

const JOBS = "/api/me/desk-voice-jobs";

/** A call of `voice.speed`, as a hub hands it to Desk. */
export type VoiceJob = DeskJob<"speed">;

/** What a `voice.speed` call asks for, when it asks for something Desk can do. */
const asked = (input: unknown): { speed: number } | { change: Step } | null => {
  const { speed, change } = (input ?? {}) as { speed?: unknown; change?: unknown };
  if (typeof speed === "number" && speed >= SLOWEST && speed <= FASTEST && change === undefined) return { speed };
  if ((change === "slower" || change === "faster") && speed === undefined) return { change };
  return null;
};

const refused = (error: string): DeskAnswer => ({ ok: false, body: { error } });

/** Desk's answer to `job` from hub `hub`: agent `hub/agent` speaks at the
 *  speed asked for from now on, kept with Desk's other voice choices. */
export const answerVoiceJob = async (hub: string, job: VoiceJob): Promise<DeskAnswer> => {
  if (job.kind !== "speed") return refused("This Desk can't do that: it may need updating.");
  const want = asked(job.input);
  if (!want) return refused(`Give speed, from ${SLOWEST} to ${FASTEST}, or change: slower or faster.`);
  if (!useSettings.getState().loaded) await useSettings.getState().load();
  const key = agentKey({ hubId: hub, id: job.agent });
  const was = speedOf(key);
  const speed = "speed" in want ? asSpeed(want.speed) : stepped(was, want.change);
  setSpeed(key, speed);
  const engine = voiceEngine(useSettings.getState().voiceEngine);
  const heard = engine.cloud ? { heard: `${engine.label} relays your answers in its own voice, at its own pace: this speed is for what Desk reads aloud.` } : {};
  return { ok: true, body: { speed, was, ...heard } };
};

/** Keeps every workspace Desk is signed in to handing it the person's
 *  agents' `voice.speed` calls. */
export const useVoiceJobs = (): void => useDeskJobs(JOBS, answerVoiceJob);
