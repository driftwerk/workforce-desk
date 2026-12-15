import { useEffect, useMemo, useRef } from "react";
import { subscribe } from "../platform";
import { useSettings } from "../settings/store";
import { useVoiceStore } from "../voice/store";
import { faceModel, onFace } from "./api";
import type { Shown } from "./model";
import { ModelFace } from "./ModelFace";
import { Rig } from "./Rig";
import { inConversation, NOTHING_HEARD, told, useSenses } from "./senses";
import { useFaceStore } from "./store";

const openModel = async (box: HTMLElement): Promise<Shown> => {
  const [{ openVrm }, bytes] = await Promise.all([import("./vrm"), faceModel()]);
  return openVrm(box, bytes);
};

function Head() {
  const heard = useRef(NOTHING_HEARD);
  useEffect(() => subscribe(onFace((e) => (heard.current = told(heard.current, e, Date.now())))), []);
  const senses = useSenses(heard, () => {
    const voice = useVoiceStore.getState();
    return { engaged: inConversation(voice.status, voice.thinking), thinking: voice.thinking, reply: voice.mood };
  });
  const model = useSettings((s) => s.talkingHeadModel);
  const chosen = useFaceStore((s) => s.chosen);
  const failed = useFaceStore((s) => s.failure !== null);
  const open = useMemo(() => (model ? (box: HTMLElement) => openModel(box) : null), [model]);
  const drawn = <Rig className="talking-head" senses={senses} />;
  return open && !failed ? (
    <ModelFace
      key={chosen}
      className="talking-head"
      open={open}
      senses={senses}
      meanwhile={drawn}
      opened={(face) => useFaceStore.setState({ terms: face.terms })}
      failed={(why) => useFaceStore.setState({ failure: why })}
    />
  ) : (
    drawn
  );
}

/** A face that lip-syncs agents' spoken replies and listens while the
 *  person speaks: shown while Settings › Voice has it and voice is on. It
 *  wears Desk's drawing, or the VRM model chosen there, or the drawing
 *  again if that can't be shown. */
export function TalkingHead() {
  const on = useSettings((s) => s.talkingHead);
  const voiceOn = useVoiceStore((s) => s.status.state !== "off" && s.status.state !== "downloading");
  return on && voiceOn ? <Head /> : null;
}
