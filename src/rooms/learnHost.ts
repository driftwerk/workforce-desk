// What a wf-learn exercise in a conversation can do in Desk: say a word aloud
// in the language being learnt, play a video kept in the conversation, and
// read its subtitles.

import type { RichHost } from "@workforce/rich";
import type { HubAccount } from "../chat/types";
import { pairedHub } from "../hub/net";
import { fileUrl } from "../platform";

/** The most a subtitle file may be: hours of cues, with room to spare. */
export const MAX_SUBTITLE_BYTES = 2 * 1024 * 1024;

/** The system voice for `lang` (`pt-BR`), else one for its language (`pt`). */
const voiceFor = (synth: SpeechSynthesis, lang: string): SpeechSynthesisVoice | undefined => {
  const tag = (l: string) => l.toLowerCase().replace(/_/g, "-");
  const voices = synth.getVoices();
  const want = tag(lang);
  const language = want.split("-")[0]!;
  return voices.find((v) => tag(v.lang) === want) ?? voices.find((v) => tag(v.lang) === language || tag(v.lang).startsWith(language + "-"));
};

/** Says `text` in the system's voice for `lang`, resolving once it has been
 *  said. A word said while another is still being said replaces it. */
export const speakWith =
  (synth: SpeechSynthesis) =>
  (text: string, lang?: string): Promise<void> =>
    new Promise((resolve, reject) => {
      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      if (lang) {
        utterance.lang = lang;
        const voice = voiceFor(synth, lang);
        if (voice) utterance.voice = voice;
      }
      // Slower than conversation: these are words being learnt.
      utterance.rate = 0.9;
      utterance.onend = () => resolve();
      utterance.onerror = (e) => (e.error === "interrupted" || e.error === "canceled" ? resolve() : reject(new Error(e.error)));
      synth.speak(utterance);
    });

/** The learning members of a conversation's rich host: speech when the system
 *  has it, and the conversation's own files when its hub is known. */
export function learnHost(hub: HubAccount | undefined, agent: string | undefined): Pick<RichHost, "speak" | "mediaUrl" | "fetchFile"> {
  const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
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
  return { ...(synth ? { speak: speakWith(synth) } : {}), ...files };
}
