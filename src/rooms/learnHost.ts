// What a wf-learn exercise in a conversation can do in Desk: say a word aloud
// in its agent's voice, play a video kept in the conversation, and
// read its subtitles.

import type { RichHost } from "@workforce/rich";
import type { Agent, HubAccount } from "../chat/types";
import { pairedHub } from "../hub/net";
import { fileUrl } from "../platform";
import { useSettings } from "../settings/store";
import { tryVoice } from "../voice/api";
import { voiceFor } from "../voice/route";

/** The most a subtitle file may be: hours of cues, with room to spare. */
export const MAX_SUBTITLE_BYTES = 2 * 1024 * 1024;

/** Says `text` in agent `key`'s own voice (else Desk's default) through
 *  Desk's voice output, which the listener knows is Desk talking, so a Talk
 *  mode's open mic never takes it for the person. Rejects with what went
 *  wrong, in words. */
export const speakAs =
  (key: string, play: typeof tryVoice = tryVoice) =>
  async (text: string): Promise<void> => {
    const [hubId, ...rest] = key.split("/");
    const { agentVoices, defaultVoice } = useSettings.getState();
    const voice = voiceFor({ hubId: hubId!, id: rest.join("/") } as Agent, agentVoices, defaultVoice);
    // Kokoro, Desk's own voice, speaks English only.
    if (voice.provider === "kokoro") throw new Error("This agent's voice speaks English only. Choose another in Settings → Voice.");
    const problem = await play(voice, text);
    if (problem) throw new Error(problem);
  };

/** The learning members of a conversation's rich host, once its hub is
 *  known: words said in its agent's voice, and its own files. */
export function learnHost(hub: HubAccount | undefined, agent: string | undefined): Pick<RichHost, "speak" | "mediaUrl" | "fetchFile"> {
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
  return hub && agent ? { speak: speakAs(`${hub.id}/${agent}`), ...files } : files;
}
