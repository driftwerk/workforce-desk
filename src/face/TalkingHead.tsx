import { useEffect, useMemo, useRef, useState } from "react";
import { subscribe } from "../platform";
import { useSettings } from "../settings/store";
import type { VoiceStatus } from "../voice/api";
import { useVoiceStore } from "../voice/store";
import { faceModel, onFace, showFace } from "./api";
import type { Shown } from "./model";
import { ModelFace } from "./ModelFace";
import { moodOf, type Mood } from "./mood";
import type { Senses } from "./motion";
import { NOTHING_HEARD, Rig, sensing, told } from "./Rig";

/** Whether a spoken conversation is going on: a cloud session open, speech
 *  being heard, said or answered, or a DM holding the microphone. */
export const inConversation = (status: VoiceStatus, thinking: boolean): boolean =>
  thinking ||
  status.state === "live" ||
  status.state === "heard-name" ||
  status.state === "speaking" ||
  status.state === "transcribing" ||
  (status.state === "listening" && status.conversation !== null);

/** The face as voice tells it: its speech, the person, and the
 *  conversation as the voice store has it. Drawn by Desk, or the VRM model
 *  Settings › Voice has chosen; the drawing again if that can't be shown. */
function Head() {
  const heard = useRef(NOTHING_HEARD);
  useEffect(() => subscribe(onFace((e) => (heard.current = told(heard.current, e, Date.now())))), []);
  const [senses] = useState(() => {
    const sense = sensing();
    let reply: { text: string | null; mood: Mood } = { text: null, mood: "neutral" };
    return (now: number): Senses => {
      const voice = useVoiceStore.getState();
      if (voice.reply !== reply.text) reply = { text: voice.reply, mood: moodOf(voice.reply ?? "") };
      return sense(heard.current, { engaged: inConversation(voice.status, voice.thinking), thinking: voice.thinking, reply: reply.mood }, now);
    };
  });
  const model = useSettings((s) => s.talkingHeadModel);
  const [failed, setFailed] = useState<string | null>(null);
  const open = useMemo(
    (): ((box: HTMLElement) => Promise<Shown>) | null =>
      model
        ? async (box) => {
            const [{ openVrm }, bytes] = await Promise.all([import("./vrm"), faceModel()]);
            return openVrm(box, bytes);
          }
        : null,
    [model],
  );
  return open && failed !== model ? (
    <ModelFace className="talking-head" open={open} senses={senses} failed={() => setFailed(model)} />
  ) : (
    <Rig className="talking-head" senses={senses} />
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
