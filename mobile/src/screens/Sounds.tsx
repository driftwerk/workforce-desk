import { useEffect, useRef, useState, type ReactNode } from "react";
import { asSpeed, FASTEST, GRID, NORMAL, PRESETS, SLOWEST, speedLabel } from "../../../src/voice/speed";
import { useComputer } from "../computers";
import { FetchLanguages } from "../FetchLanguages";
import { heardIn, hearingWords, lacksWords, unfetchedWords } from "../hearing";
import { Icon } from "../icons";
import { partsOf } from "../keys";
import { push } from "../nav";
import { PlaceTrouble } from "../Place";
import { nameOf, placeOf, usePlaces } from "../places";
import { stopSample } from "../sample";
import { fetchSet, setOf, useSpeech } from "../speech";
import { useAgentName } from "../talking";
import { Bar, Button, Empty, Problem } from "../ui";
import type { Computer } from "../native";
import { PlayButton, useSilence, VoiceList } from "../VoiceRows";
import { agentKey, chooseDefault, chooseVoice, DEFAULT, HERE, isSpoken, ownOf, readVoices, spokenIn, useChoosing, useSpeaker, useVoices, useVoicesHere, useVoicesOf, type Change, type Choosing, type Voice, type Voices, type Whose } from "../voices";
import { addKey, modelOf, nameVoice, OPEN_DESK_ONCE, privacyWords, UPDATE_DESK, WAITS } from "../voiceWords";

/** How one agent sounds, and choosing that. */
export function Sounds({ at }: { at: string }) {
  const { place: id, id: agent } = partsOf(at);
  const place = usePlaces().find((p) => p.id === id) ?? placeOf(id);
  const speaker = useSpeaker(place);
  const name = useAgentName(at);
  return (
    <main className="screen">
      <Bar title={`How ${name} sounds`} note={place && nameOf(place)} />
      {speaker ? <VoicesOf computer={speaker.computer}>{(voices) => <OfAgent key={agentKey({ place: speaker.place, agent })} computer={speaker.computer.id} voices={voices} place={speaker.place} agent={agent} name={name} at={at} />}</VoicesOf> : <NoSpeaker />}
      {speaker && (
        <>
          <Heard computer={speaker.computer.id} whose={{ place: speaker.place, agent }} name={name} />
          <button type="button" className="link" onClick={() => push({ page: "voice" })}>
            Voice settings
          </button>
        </>
      )}
    </main>
  );
}

/** The voice of every agent nobody has set. */
export function DefaultVoice({ computer: id }: { computer: string }) {
  const computer = useComputer(id);
  return (
    <main className="screen">
      <Bar title="Default voice" note={computer?.name} />
      {computer ? <VoicesOf computer={computer}>{(voices) => <OfDefault computer={id} voices={voices} />}</VoicesOf> : <NoSpeaker />}
    </main>
  );
}

export const NoSpeaker = () => (
  <>
    <Empty title="Desk’s own voice speaks">Connect your computer to use Fish Audio voices.</Empty>
    <Button kind="main" onPress={() => push({ page: "pair" })}>
      Connect my computer
    </Button>
  </>
);

/** What there is to choose from at `computer`, or why there is nothing yet. */
export function VoicesOf({ computer, children }: { computer: Computer; children: (voices: Voices) => ReactNode }) {
  const voices = useVoicesOf(computer.id);
  const makes = useVoices((s) => s.makes[computer.id]);
  const unread = useVoices((s) => s.unread[computer.id]);
  useEffect(() => stopSample, []);
  const body = () => {
    if (makes === false) return <Empty title="Desk’s own voice speaks">{UPDATE_DESK}</Empty>;
    if (!voices && computer.link === "online" && unread)
      return (
        <>
          <Empty title="Your voices couldn’t be read">Desk’s own voice speaks until they are.</Empty>
          <Button onPress={() => void readVoices(computer.id)}>Try again</Button>
        </>
      );
    if (!voices) return computer.link === "online" ? <Empty title="Getting your voices…" /> : <Empty title="This phone hasn’t read your voices yet">They show here once your computer is connected.</Empty>;
    if (!voices.movedOver) return <Empty title="Desk’s own voice speaks">{OPEN_DESK_ONCE}</Empty>;
    return children(voices);
  };
  return (
    <>
      <PlaceTrouble place={computer} />
      {body()}
    </>
  );
}

const sameVoice = (voices: Voices, a: Voice, b: Voice): boolean => {
  const model = (v: Voice) => voices.providers.filter((p) => p.id === v.provider).map((p) => modelOf(p, v)?.id)[0];
  return a.provider === b.provider && a.voice === b.voice && model(a) === model(b);
};

function OfAgent({ computer, voices, place, agent, name, at }: { computer: string; voices: Voices; place: string; agent: string; name: string; at: string }) {
  const own = ownOf(voices, place, agent);
  const isOwn = isSpoken(voices, own.voice);
  const voice = spokenIn(voices, own.voice);
  const ofOwn = useChoosing(computer, own);
  const ofDefault = useChoosing(computer, null);
  const choosing = isOwn || !ofDefault.waits ? ofOwn : { ...ofOwn, waits: ofOwn.waits ?? ofDefault.waits, isVoice: true };
  const chooses = (change: Omit<Change, keyof Whose>) => chooseVoice(computer, { place, agent, ...change });
  return (
    <>
      <Now computer={computer} voices={voices} voice={voice} speed={own.speed} isDefault={!isOwn} whose={`${name}’s`} {...choosing} />
      <Choices computer={computer} voices={voices} voice={voice} speed={own.speed} whose={at} onChoose={(v) => chooses({ voice: !isOwn && sameVoice(voices, v, voice) ? own.voice : v })} />
      <Speed name={name} voices={voices} voice={voice} speed={own.speed} onChoose={(speed) => chooses({ speed })} />
      {isOwn && <Button onPress={() => chooses({ voice: null })}>Use the default voice</Button>}
    </>
  );
}

/** What the agent is heard in, which is chosen on the computer, whether or not
 *  that has its voice. */
function Heard({ computer, whose, name }: { computer: string; whose: Whose; name: string }) {
  const voices = useVoicesOf(computer);
  const makes = useVoices((s) => s.makes[computer]);
  const speech = useSpeech((s) => s.speech);
  const isHere = setOf(speech, "languages")?.step.type === "ready";
  if (!voices || makes === false) return null;
  const hearing = heardIn(voices, whose);
  const { title, text } = hearingWords(hearing, name, voices.hearing === undefined);
  return (
    <section className="group" aria-label="What it understands">
      <h2 className="heading">What {name} understands</h2>
      <div className="card fetch">
        <div>
          <h3>{title}</h3>
          <p className="muted">{text}</p>
        </div>
        {hearing.more && !hearing.isOnlyThere && !isHere && (
          <>
            <p>{unfetchedWords(hearing)}</p>
            <FetchLanguages />
          </>
        )}
        {hearing.more && !hearing.isOnlyThere && isHere && <LoadAgain cantLoad={speech!.cantLoad ? lacksWords(speech, hearing) : null} />}
      </div>
    </section>
  );
}

/** That the model couldn't be loaded, and trying it again, which the next
 *  conversation does. */
function LoadAgain({ cantLoad }: { cantLoad: string | null }) {
  const [asked, setAsked] = useState(false);
  if (!cantLoad && !asked) return null;
  return (
    <>
      <p role="status">{cantLoad ?? "It’s tried again as your next conversation starts."}</p>
      {cantLoad && (
        <Button
          onPress={() => {
            setAsked(true);
            fetchSet("languages", "free");
          }}
        >
          Try again
        </Button>
      )}
    </>
  );
}

function OfDefault({ computer, voices }: { computer: string; voices: Voices }) {
  const voice = spokenIn(voices, null);
  const choosing = useChoosing(computer, null);
  return (
    <>
      <p className="muted lead">Agents speak in it unless you chose a voice for them.</p>
      <Now computer={computer} voices={voices} voice={voice} speed={NORMAL} isDefault whose="your agents’" {...choosing} />
      <Choices computer={computer} voices={voices} voice={voice} speed={NORMAL} whose={DEFAULT} onChoose={(v) => chooseDefault(computer, v)} />
    </>
  );
}

/** The voice now, where its words go, and whether the computer knows. */
function Now({ computer, voices, voice, speed, isDefault, whose, waits, isVoice, problem }: { computer: string; voices: Voices; voice: Voice; speed: number; isDefault: boolean; whose: string } & Choosing) {
  const { name, description, maker, model } = nameVoice(voices, useVoicesHere(), voice);
  const lacksKey = voices.providers.find((p) => p.id === voice.provider && !p.hasKey);
  const silence = useSilence(computer, voice);
  const [unheard, setUnheard] = useState<string | null>(null);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (problem) card.current?.scrollIntoView?.({ block: "nearest" });
  }, [problem]);
  return (
    <section ref={card} className="card now" aria-label="The voice now">
      <div className="now-voice">
        <div className="row-words">
          <b>{name}</b>
          <span className="muted">{[maker, model].filter((x) => x && x !== name).join(" · ") || description}</span>
        </div>
        {isDefault && <span className="tag">Default</span>}
        {!lacksKey && <PlayButton computer={computer} voice={voice} speed={speed} name={name} maker={maker} onProblem={setUnheard} />}
      </div>
      <p className="muted">{lacksKey ? `${addKey(lacksKey)} Until then Desk’s own voice speaks.` : privacyWords(voice, maker, whose)}</p>
      {!lacksKey && silence && <p className="muted">{silence}</p>}
      <p className="now-news" role="status">
        {waits && WAITS[waits === "away" && isVoice && voice.provider !== HERE ? "unused" : waits]}
      </p>
      <Problem>{problem ?? unheard}</Problem>
    </section>
  );
}

/** The voices, and the model they speak with. */
function Choices({ computer, voices, voice, speed, whose, onChoose }: { computer: string; voices: Voices; voice: Voice; speed: number; whose: string; onChoose: (voice: Voice) => void }) {
  const here = useVoicesHere();
  const provider = voices.providers.find((p) => p.id === voice.provider);
  return (
    <>
      <VoiceList computer={computer} voices={voices} here={here} now={voice} speed={speed} onChoose={onChoose} onAdd={() => push({ page: "addVoice", computer, for: whose })} />
      {provider && provider.models.length > 1 && (
        <section className="group">
          <h2 className="heading">Model</h2>
          <ul className="card rows">
            {provider.models.map((m) => {
              const isChosen = modelOf(provider, voice)?.id === m.id;
              return (
                <li key={m.id}>
                  <button type="button" className="row whole" aria-pressed={isChosen} onClick={() => onChoose({ ...voice, model: m.id })}>
                    <span className="row-words">
                      <b>{m.name}</b>
                      <span className="state">{m.note}</span>
                    </span>
                    {isChosen && <Icon name="check" size={18} />}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

/** How long the slider rests before its speed is kept, where nothing says that
 *  it was let go, as with VoiceOver. */
const RESTS_MS = 700;

/** How fast an agent speaks: a preset, or anywhere between on the slider, kept
 *  when it's let go. */
function Speed({ name, voices, voice, speed, onChoose }: { name: string; voices: Voices; voice: Voice; speed: number; onChoose: (speed: number) => void }) {
  const [sliding, setSliding] = useState<number | null>(null);
  const shown = sliding ?? speed;
  const provider = voices.providers.find((p) => p.id === voice.provider);
  const isFixed = voice.provider !== HERE && !!provider && modelOf(provider, voice)?.ownSpeedOnly;
  const commit = () => {
    if (sliding !== null && sliding !== speed) onChoose(sliding);
    setSliding(null);
  };
  const latest = useRef(commit);
  latest.current = commit;
  useEffect(() => {
    if (sliding === null) return;
    const timer = setTimeout(() => latest.current(), RESTS_MS);
    return () => clearTimeout(timer);
  }, [sliding]);
  useEffect(() => () => latest.current(), []);
  return (
    <section className="group">
      <h2 className="heading">Speaking speed</h2>
      {isFixed ? (
        <p className="space muted">This model speaks at normal speed only.</p>
      ) : (
        <div className="card speed">
          <div className="speeds" role="group" aria-label={`How fast ${name} speaks`}>
            {PRESETS.map((preset) => (
              <button key={preset} type="button" aria-pressed={shown === preset} onClick={() => onChoose(preset)}>
                {speedLabel(preset)}
              </button>
            ))}
          </div>
          <label>
            <span className="muted">Slower</span>
            <input
              type="range"
              min={SLOWEST}
              max={FASTEST}
              step={GRID}
              value={shown}
              aria-label="Speaking speed"
              aria-valuetext={speedLabel(shown)}
              onChange={(e) => setSliding(asSpeed(Number(e.target.value)))}
              onPointerUp={commit}
              onTouchEnd={commit}
              onKeyUp={commit}
              onBlur={commit}
            />
            <span className="muted">Faster</span>
          </label>
          <p className="muted">{speedLabel(shown)}</p>
        </div>
      )}
    </section>
  );
}
