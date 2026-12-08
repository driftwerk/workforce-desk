// What a wf-learn exercise in a conversation can do in Desk: say a word aloud
// in its agent's voice, play a video kept in the conversation, and
// read its subtitles.

import type { RichHost } from "@workforce/rich";
import type { Agent, HubAccount } from "../chat/types";
import { pairedHub } from "../hub/net";
import { fileUrl, invoke } from "../platform";
import { useSettings } from "../settings/store";
import { tryVoice, type Hearing } from "../voice/api";
import { hearingIn, voiceFor } from "../voice/route";

/** The most a subtitle file may be: hours of cues, with room to spare. */
export const MAX_SUBTITLE_BYTES = 2 * 1024 * 1024;

/** Says `text` in agent `key`'s own voice (else Desk's default), at its
 *  speed, through Desk's voice output, which the listener knows is Desk
 *  talking, so a Talk mode's open mic never takes it for the person.
 *  Rejects with what went wrong, in words. */
export const speakAs =
  (key: string, play: typeof tryVoice = tryVoice) =>
  async (text: string): Promise<void> => {
    const [hubId, ...rest] = key.split("/");
    const { agentVoices, defaultVoice, voiceSpeeds } = useSettings.getState();
    const voice = voiceFor({ hubId: hubId!, id: rest.join("/") } as Agent, agentVoices, defaultVoice, voiceSpeeds);
    // Kokoro, Desk's own voice, speaks English only.
    if (voice.provider === "kokoro") throw new Error("This agent's voice speaks English only. Choose another in Settings → Voice.");
    const problem = await play(voice, text);
    if (problem) throw new Error(problem);
  };

/** Ends the recording `listen` started; null while none is. */
let stopHeard: (() => void) | null = null;
/** Lets go of a recording left running, as if nothing was said. */
let dropHeard: (() => void) | null = null;

/** Hears the person once, for the exercise itself (`voice_listen_start`, from
 *  the voice work): it takes the microphone from a talk, and nothing heard
 *  reaches the agent. Resolves with what was said once `stopListening` ends
 *  it, null when nothing was; rejects, worded for the person, when the
 *  microphone isn't allowed. One recording at a time: a new one drops one
 *  left running (an exercise scrolled away from, say), which hears nothing.
 *  Heard as `hears`: in more than English unless said otherwise. */
export const listen = async (call: typeof invoke = invoke, hears: Hearing = "multilingual"): Promise<{ text: string } | null> => {
  if (stopHeard) {
    dropHeard?.();
    stopHeard = dropHeard = null;
    await call("voice_listen_cancel").catch(() => undefined);
  }
  await call("voice_listen_start", { hears });
  return new Promise((resolve, reject) => {
    dropHeard = () => resolve(null);
    stopHeard = () => {
      stopHeard = dropHeard = null;
      call<string | null>("voice_listen_stop").then((text) => resolve(text?.trim() ? { text } : null), reject);
    };
  });
};

/** What an exercise from agent `key` is heard in: the language someone's
 *  learning with them, else more than English, as an exercise is practice
 *  in another language whatever the agent is heard in otherwise. */
export const exerciseHearing = (key: string): Hearing => {
  const { multilingual, learning } = useSettings.getState();
  const hearing = hearingIn(key, multilingual, learning);
  return typeof hearing === "object" ? hearing : "multilingual";
};

/** Ends what `listen` is hearing. */
export const stopListening = (): void => stopHeard?.();

/** The learning members of a conversation's rich host, once its hub is
 *  known: words said in its agent's voice, and its own files. */
export function learnHost(hub: HubAccount | undefined, agent: string | undefined): Pick<RichHost, "speak" | "listen" | "stopListening" | "mediaUrl" | "fetchFile"> {
  const files: Pick<RichHost, "mediaUrl" | "fetchFile"> =
    hub && agent
      ? {
          mediaUrl: (artifact) => fileUrl(hub, agent, artifact),
          fetchFile: async (artifact) => {
            const path = `/api/agents/${encodeURIComponent(agent)}/attachments/${encodeURIComponent(artifact)}`;
            const res = await pairedHub(hub).fetch("GET", path);
            if (!res.ok) throw new Error(`the workspace answered ${res.status}`);
            if (Number(res.headers.get("content-length") ?? 0) > MAX_SUBTITLE_BYTES) throw new Error("the file is too big");
            const blob = await res.blob();
            if (blob.size > MAX_SUBTITLE_BYTES) throw new Error("the file is too big");
            return blob;
          },
        }
      : {};
  return hub && agent ? { speak: speakAs(`${hub.id}/${agent}`), listen: () => listen(invoke, exerciseHearing(`${hub.id}/${agent}`)), stopListening, ...files } : files;
}
