import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { FaceEvent } from "../api";
import { moodOf, type Mood } from "../mood";
import type { Senses } from "../motion";
import { Rig } from "../Rig";
import { NOTHING_HEARD, told, useSenses, type Around } from "../senses";
import type { Shown } from "../model";
import { ModelFace } from "../ModelFace";
import { openVrm } from "../vrm";
import { FACES } from "./faces";
import { gate, loudness, QUIET } from "./hearing";
import { heardAt, lipsFor, louder, said, speakers, type Speaker } from "./voice";

const SAMPLES: { label: string; text: string }[] = [
  { label: "Plain", text: "I've had a look at the build. Three of the tests touch the voice code, so I'll start there and tell you what I find." },
  { label: "Good news", text: "Good news: it's all done. The tests passed, and the pull request is ready for you to try." },
  { label: "Bad news", text: "Sorry, I couldn't finish that. The build failed on Windows, and I don't know why yet." },
  { label: "A question", text: "Do you want me to carry on with the next ticket, or wait until you've tried this one?" },
];

const MOODS: (Mood | "auto")[] = ["auto", "neutral", "pleased", "thinking", "sorry"];

/** How far ahead speech is started, so it starts whole. */
const START_DELAY_S = 0.05;
/** How often the microphone is read. */
const EAR_MS = 20;

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="playground-panel">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Slider({ label, value, min, max, step, show, onChange }: { label: string; value: number; min: number; max: number; step: number; show: string; onChange: (v: number) => void }) {
  return (
    <label className="playground-slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <output>{show}</output>
    </label>
  );
}

/** Desk's talking head on its own, to speak to and listen to. */
export function Playground() {
  const [text, setText] = useState(SAMPLES[0]!.text);
  const [voices, setVoices] = useState<Speaker[] | null>(null);
  const [voice, setVoice] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [talkOver, setTalkOver] = useState(true);
  const [engaged, setEngaged] = useState(true);
  const [mood, setMood] = useState<Mood | "auto">("auto");
  const [size, setSize] = useState(380);
  const [gain, setGain] = useState(1);
  const [nudge, setNudge] = useState(0);
  const [threshold, setThreshold] = useState(0.02);
  const [faceId, setFaceId] = useState("drawn");
  const [ownVrm, setOwnVrm] = useState<{ name: string; url: string } | null>(null);

  const heard = useRef(NOTHING_HEARD);
  const around = useRef<Around>({ engaged, thinking: false, reply: "neutral" });
  around.current.engaged = engaged;
  const forced = useRef(mood);
  forced.current = mood;
  const live = useRef({ talkOver, threshold });
  live.current = { talkOver, threshold };
  const ctx = useRef<AudioContext | null>(null);
  const playing = useRef<AudioBufferSourceNode | null>(null);
  const meter = useRef<HTMLDivElement>(null);
  const spoken = useRef(new Map<string, Promise<AudioBuffer>>());

  const sensed = useSenses(heard, () => around.current);
  const senses = useCallback(
    (now: number): Senses => {
      const s = sensed(now);
      return forced.current === "auto" ? s : { ...s, mood: forced.current };
    },
    [sensed],
  );

  const [model, setModel] = useState<{ terms: string } | { failed: string } | null>(null);

  const open = useMemo((): ((box: HTMLElement) => Promise<Shown>) | null => {
    const face = FACES.find((f) => f.id === faceId);
    const bytes =
      faceId === "own" && ownVrm
        ? () => fetch(ownVrm.url).then((r) => r.arrayBuffer())
        : face?.kind === "vrm"
          ? () => fetch(face.url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`Couldn't fetch the model: ${r.status}`))))
          : null;
    return bytes && (async (box) => openVrm(box, await bytes()));
  }, [faceId, ownVrm]);

  useEffect(() => setModel(null), [open]);

  const chooseVrm = (file: File | undefined) => {
    if (!file) return;
    if (ownVrm) URL.revokeObjectURL(ownVrm.url);
    setOwnVrm({ name: file.name, url: URL.createObjectURL(file) });
    setFaceId("own");
  };

  const tell = (e: FaceEvent) => (heard.current = told(heard.current, e, Date.now()));
  const audio = useCallback(() => (ctx.current ??= new AudioContext()), []);

  const hush = () => {
    const source = playing.current;
    playing.current = null;
    source?.stop();
    tell({ kind: "hush" });
  };

  const speak = async (sound: (c: AudioContext) => Promise<AudioBuffer>, reply: Mood) => {
    setBusy(true);
    setNote("");
    try {
      const c = audio();
      await c.resume();
      const clip = await sound(c);
      const lips = await lipsFor(clip);
      if (playing.current) hush();
      const source = c.createBufferSource();
      source.buffer = clip;
      source.connect(c.destination);
      source.onended = () => {
        if (playing.current === source) playing.current = null;
      };
      source.start(c.currentTime + START_DELAY_S);
      playing.current = source;
      around.current.reply = reply;
      tell({ kind: "speak", at: heardAt(Date.now(), START_DELAY_S, c.outputLatency || c.baseLatency, nudge), step: lips.step, mouths: louder(lips.mouths, gain) });
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** `words` in `speaker`'s voice, read once. */
  const reading = useCallback((words: string, speaker: string): Promise<AudioBuffer> => {
    const key = `${speaker}\n${words}`;
    const known = spoken.current.get(key);
    if (known) return known;
    const clip = said(audio(), words, speaker);
    spoken.current.set(key, clip);
    clip.catch(() => spoken.current.delete(key));
    return clip;
  }, [audio]);

  const say = (words: string) => void speak(() => reading(words, voice), moodOf(words));

  const playFile = (file: File | undefined) => {
    if (file) void speak(async (c) => c.decodeAudioData(await file.arrayBuffer()), "neutral");
  };

  useEffect(() => {
    void speakers().then((found) => {
      setVoices(found);
      if (!found) setNote("Reading text aloud needs macOS's say; play an audio file instead.");
    });
  }, []);

  useEffect(() => {
    if (voices) SAMPLES.forEach((s) => void reading(s.text, voice).catch(() => undefined));
  }, [voices, voice, reading]);

  useEffect(() => {
    if (!micOn) return;
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    void navigator.mediaDevices
      .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } })
      .then((s) => {
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        const analyser = audio().createAnalyser();
        analyser.fftSize = 1024;
        audio().createMediaStreamSource(s).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        let g = QUIET;
        timer = window.setInterval(() => {
          analyser.getFloatTimeDomainData(samples);
          const level = loudness(samples);
          const next = gate(g, level, live.current.threshold, Date.now());
          if (next.speaking !== g.speaking) {
            tell({ kind: "hearing", speaking: next.speaking });
            if (next.speaking && live.current.talkOver && playing.current) hush();
          }
          if (next.speaking) tell({ kind: "level", level });
          g = next;
          meter.current?.style.setProperty("--level", String(Math.min(level / (live.current.threshold * 4), 1)));
          meter.current?.classList.toggle("speaking", g.speaking);
        }, EAR_MS);
      })
      .catch((e: unknown) => {
        setNote(`The microphone isn't available: ${e instanceof Error ? e.message : String(e)}`);
        setMicOn(false);
      });
    return () => {
      stopped = true;
      window.clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
      tell({ kind: "hearing", speaking: false });
    };
  }, [micOn]);

  return (
    <main className="playground">
      <div className="playground-stage">
        <div className="playground-face-box" style={{ width: size }}>
          {open ? (
            <ModelFace
              key={faceId === "own" ? ownVrm?.url : faceId}
              className="playground-face"
              open={open}
              senses={senses}
              meanwhile={<Rig className="playground-face" senses={senses} />}
              opened={(face) => setModel({ terms: face.terms })}
              failed={(why) => setModel({ failed: why })}
            />
          ) : (
            <Rig className="playground-face" senses={senses} />
          )}
        </div>
        {open && !model && <p className="playground-hint">Fetching the model…</p>}
        {model && ("failed" in model ? <p className="playground-note">{model.failed}</p> : <p className="playground-terms">{model.terms}</p>)}
        {busy ? <p className="playground-hint">Getting it ready to say…</p> : note && <p className="playground-note">{note}</p>}
      </div>
      <div className="playground-controls">
        <h1>Talking head</h1>
        <Panel title="Face">
          <div className="playground-row">
            <select value={faceId} onChange={(e) => setFaceId(e.target.value)}>
              {FACES.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
              {ownVrm && <option value="own">Yours: {ownVrm.name}</option>}
            </select>
            <label className="playground-file">
              Your own .vrm…
              <input
                type="file"
                accept=".vrm"
                onChange={(e) => {
                  chooseVrm(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
        </Panel>
        <Panel title="Speak">
          <div className="playground-row">
            {SAMPLES.map((s) => (
              <button key={s.label} disabled={busy || !voices} onClick={() => say(s.text)}>
                {s.label}
              </button>
            ))}
          </div>
          <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="playground-row">
            <button disabled={busy || !voices || !text.trim()} onClick={() => say(text)}>
              Say it
            </button>
            <select value={voice} onChange={(e) => setVoice(e.target.value)} disabled={!voices}>
              <option value="">Default voice</option>
              {voices?.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name} ({v.locale})
                </option>
              ))}
            </select>
            <label className="playground-file">
              Play a file…
              <input
                type="file"
                accept="audio/*"
                disabled={busy}
                onChange={(e) => {
                  playFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
        </Panel>
        <Panel title="Interrupt">
          <div className="playground-row">
            <button onClick={hush}>Stop talking</button>
            <label>
              <input type="checkbox" checked={talkOver} onChange={(e) => setTalkOver(e.target.checked)} /> Talking over it stops it
            </label>
          </div>
        </Panel>
        <Panel title="Listen">
          <div className="playground-row">
            <button
              onClick={() => {
                void audio().resume();
                setMicOn((on) => !on);
              }}
            >
              {micOn ? "Stop listening" : "Listen to me"}
            </button>
            <label>
              <input type="checkbox" checked={engaged} onChange={(e) => setEngaged(e.target.checked)} /> In a conversation
            </label>
          </div>
          <div ref={meter} className="playground-meter" />
          <Slider label="Mic threshold" value={threshold} min={0.004} max={0.1} step={0.002} show={threshold.toFixed(3)} onChange={setThreshold} />
        </Panel>
        <Panel title="Mood">
          <div className="playground-row">
            {MOODS.map((m) => (
              <button key={m} className={m === mood ? "on" : ""} onClick={() => setMood(m)}>
                {m === "auto" ? "From the words" : m[0]!.toUpperCase() + m.slice(1)}
              </button>
            ))}
          </div>
        </Panel>
        <Panel title="Feel">
          <Slider label="Size" value={size} min={160} max={640} step={10} show={`${size}px`} onChange={setSize} />
          <Slider label="Mouth" value={gain} min={0.4} max={1.8} step={0.05} show={`×${gain.toFixed(2)}`} onChange={setGain} />
          <Slider label="Lip timing" value={nudge} min={-200} max={200} step={10} show={`${nudge > 0 ? "+" : ""}${nudge} ms`} onChange={setNudge} />
        </Panel>
        <p className="playground-hint">
          Leave it alone to see it idle: blinks, glances, breathing. Out of a conversation its eyes wander more. Use headphones while it listens, or it hears itself.
        </p>
      </div>
    </main>
  );
}
