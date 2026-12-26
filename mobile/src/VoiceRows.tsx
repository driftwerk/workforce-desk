import { useState, type ReactNode } from "react";
import { Icon } from "./icons";
import { playSample, sampleKey, stopSample, useSampling } from "./sample";
import { runningIn, useSpoken } from "./spoken";
import { setOf, useSpeech } from "./speech";
import { Button, IconButton } from "./ui";
import { useComputer } from "./computers";
import { HERE, type Voice, type Voices } from "./voices";
import { addKey, HERE_NAME, nameVoice, sampleWords } from "./voiceWords";
import type { VoiceHere } from "./native";

/** Why no sample of `voice` can be heard now; null where one can. */
export const useSilence = (computer: string, voice: Pick<Voice, "provider">): string | null => {
  const isTalking = useSpoken((s) => runningIn(s) !== null);
  const isOnline = useComputer(computer)?.link === "online";
  const hasVoice = useSpeech((s) => setOf(s.speech, "talk")?.step.type === "ready");
  if (isTalking) return "You can hear samples once your conversation has ended.";
  if (voice.provider === HERE) return hasVoice ? null : "You can hear it once Desk’s voice is on this phone.";
  return isOnline ? null : "You can hear it once your computer is connected.";
};

/** Has a voice heard, or stops it. */
export function PlayButton({ computer, voice, speed, name, maker, onProblem }: { computer: string; voice: Voice; speed: number; name: string; maker: string; onProblem: (why: string | null) => void }) {
  const key = sampleKey(voice);
  const step = useSampling((s) => (s.key === key ? s.step : null));
  const isOnline = useComputer(computer)?.link === "online";
  const isSilent = useSilence(computer, voice) !== null;
  const plays = () => {
    onProblem(null);
    playSample(computer, voice, speed).catch((e: unknown) => {
      console.warn("a sample didn’t come:", e);
      onProblem(voice.provider === HERE ? "This iPhone couldn’t say it. Try again." : sampleWords(e, maker, isOnline));
    });
  };
  const label = step === "getting" ? `Getting a sample of ${name}. Stop.` : step === "playing" ? `Stop ${name}` : `Hear ${name}`;
  return <IconButton icon={step ? "stop" : "play"} label={label} busy={step === "getting"} disabled={isSilent && !step} onPress={step ? stopSample : plays} />;
}

/** One voice to choose, and to hear first. */
export function VoiceRow({ computer, voices, here, voice, speed, isChosen, note, onChoose, onProblem }: { computer: string; voices: Voices; here: readonly VoiceHere[]; voice: Voice; speed: number; isChosen: boolean; note?: string; onChoose: () => void; onProblem: (why: string | null) => void }) {
  const { name, description, maker } = nameVoice(voices, here, voice);
  const about = [note, description].filter(Boolean).join(" · ");
  return (
    <li className="with-talk">
      <button type="button" className="row" aria-pressed={isChosen} onClick={onChoose}>
        <span className="row-words">
          <b>{name}</b>
          {about && <span className="state">{about}</span>}
        </span>
        {isChosen && <Icon name="check" size={18} />}
      </button>
      <PlayButton computer={computer} voice={voice} speed={speed} name={name} maker={maker} onProblem={onProblem} />
    </li>
  );
}

/** Voices under a heading that opens them, or that say why there are none. */
export function VoiceGroup({ title, note, opens, children }: { title: string; note?: string; opens: boolean; children: ReactNode }) {
  const [isOpen, setOpen] = useState(opens);
  return (
    <section className="group">
      <h2>
        <button type="button" className="heading fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          <span>
            {title}
            {note && <span className="how-many"> {note}</span>}
          </span>
          <Icon name="next" size={18} />
        </button>
      </h2>
      {isOpen && children}
    </section>
  );
}

/** Every voice there is to choose from: the person's own and any by its id,
 *  then those each provider has, then the phone's. */
export function VoiceList({ computer, voices, here, now, speed, onChoose, onAdd, onProblem }: { computer: string; voices: Voices; here: readonly VoiceHere[]; /** What is chosen now, or stands in. */ now: Voice; speed: number; onChoose: (voice: Voice) => void; onAdd: () => void; onProblem: (why: string | null) => void }) {
  const modelFor = (provider: string): string | undefined => (now.provider === provider ? now.model : undefined) ?? voices.providers.find((p) => p.id === provider)?.models[0]?.id;
  const row = (provider: string, id: string, note?: string) => {
    const model = modelFor(provider);
    const voice: Voice = { provider, ...(model ? { model } : {}), voice: id };
    const isChosen = now.provider === provider && now.voice === id;
    return <VoiceRow key={`${provider}/${id}`} computer={computer} voices={voices} here={here} voice={voice} speed={speed} isChosen={isChosen} note={note} onChoose={() => onChoose(voice)} onProblem={onProblem} />;
  };
  const named = (provider: string): string => voices.providers.find((p) => p.id === provider)?.name ?? provider;
  return (
    <>
      {voices.custom.length > 0 && (
        <section className="group">
          <h2 className="heading">Your voices</h2>
          <ul className="card rows">{voices.custom.map((c) => row(c.provider, c.id, named(c.provider)))}</ul>
        </section>
      )}
      {voices.providers.some((p) => p.takesIds) && <Button onPress={onAdd}>Use a voice ID</Button>}
      {voices.providers.map((p) => (
        <VoiceGroup key={p.id} title={p.name} note={p.hasKey ? undefined : "needs a key"} opens={p.hasKey && now.provider === p.id && p.voices.some((v) => v.id === now.voice)}>
          {p.hasKey ? <ul className="card rows">{p.voices.map((v) => row(p.id, v.id))}</ul> : <p className="space muted">{addKey(p)}</p>}
        </VoiceGroup>
      ))}
      <VoiceGroup title={HERE_NAME} note="on this iPhone" opens={now.provider === HERE}>
        <ul className="card rows">{here.map((v) => row(HERE, v.id))}</ul>
      </VoiceGroup>
    </>
  );
}
