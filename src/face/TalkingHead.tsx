import { useEffect, useMemo, useRef } from "react";
import { useChat } from "../chat/store";
import { agentKey } from "../chat/types";
import { useDesk } from "../hub/store";
import { invoke, subscribe } from "../platform";
import { useSettings } from "../settings/store";
import { resolveTheme, useThemeStore } from "../theme/store";
import { useMic } from "../voice/mic";
import { resolveAgent } from "../voice/route";
import { useVoiceStore } from "../voice/store";
import { inConversation } from "./senses";
import { choiceId, faceShown, knownOf, retryFaces, useFaceStore } from "./store";
import { faceFor, facing } from "./wearing";
import { latest, onFaceReady, onFaceReport, sendFaceState, type FaceState } from "./window";

/** Opens the face's window, or closes it. */
export const showFaceWindow = latest((on) =>
  invoke<void>(on ? "face_window_open" : "face_window_close").then(
    () => true,
    (e: unknown) => {
      useDesk.getState().fail(e);
      return false;
    },
  ),
);

/** What the face's window is told, as it stands. */
const useFaceState = (): FaceState => {
  const speakingFor = useVoiceStore((s) => s.speakingFor);
  const talkingWith = useVoiceStore((s) => s.talkingWith);
  const named = useVoiceStore((s) => (s.status.state === "live" || s.status.state === "heard-name" ? s.status.agent : null));
  const roster = useChat((s) => s.roster);
  const called = useMemo(() => {
    const agent = named && resolveAgent(named, roster, null, null);
    return agent ? agentKey(agent) : null;
  }, [named, roster]);
  const talk = useMic((s) => s.talk);
  const hold = useMic((s) => s.hold);
  const agent = facing({ speakingFor, called, talkingWith }, { talk, hold });
  const own = useSettings((s) => s.talkingHeadModels);
  const usual = useSettings((s) => s.talkingHeadModel);
  const faces = useFaceStore((s) => s.faces);
  const face = faceFor(agent, own, usual, faces);
  const chosen = face === null ? 0 : knownOf(faces, face).chosen;
  const engaged = useVoiceStore((s) => inConversation(s.status, s.thinking));
  const thinking = useVoiceStore((s) => s.thinking);
  const reply = useVoiceStore((s) => s.mood);
  const choice = useThemeStore((s) => s.choice);
  const custom = useThemeStore((s) => s.custom);
  const systemDark = useThemeStore((s) => s.systemDark);
  const theme = useMemo(() => resolveTheme(choice, custom, systemDark), [choice, custom, systemDark]);
  return useMemo(
    () => ({ wearing: face === null ? null : { face, id: choiceId(chosen) }, around: { engaged, thinking, reply }, theme }),
    [face, chosen, engaged, thinking, reply, theme],
  );
};

function Kept() {
  const voiceOn = useVoiceStore((s) => s.status.state !== "off" && s.status.state !== "downloading");
  useEffect(() => {
    if (voiceOn) retryFaces();
    void showFaceWindow(voiceOn);
    return () => void showFaceWindow(false);
  }, [voiceOn]);

  const state = useFaceState();
  const told = useRef(state);
  told.current = state;
  useEffect(() => void sendFaceState(state).catch(() => undefined), [state]);
  useEffect(() => subscribe(onFaceReady(() => void sendFaceState(told.current).catch(() => undefined))), []);
  useEffect(() => subscribe(onFaceReport(faceShown)), []);
  return null;
}

/** The talking head, in a window of its own while Settings › Voice has it
 *  and voice is on: told what to wear (the agent being talked with's own
 *  face, else the usual one, else Desk's drawing) and the conversation
 *  around it, and telling how each model went on screen. */
export function TalkingHead() {
  return useSettings((s) => s.talkingHead) ? <Kept /> : null;
}
