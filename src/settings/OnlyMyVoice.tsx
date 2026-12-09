import { useEffect, useRef, useState } from "react";
import { openUrl, subscribe } from "../platform";
import {
  ENROL_SECONDS,
  enrolCancel,
  enrolFinish,
  enrolPrepare,
  enrolStep,
  enrolStop,
  forgetVoiceprint,
  onVoiceState,
  voiceprint,
  type EnrolStep,
  type VoiceprintSummary,
} from "../voice/api";
import { LevelMeter, chosenLabel, useAudioDevices } from "./Audio";
import { Countdown } from "./Countdown";
import { TestRoom } from "./TestRoom";
import { setAudio, useSettings } from "./store";

/** A step as the stepper names it, where to be for it, and what to read
 *  aloud: a passage, or short commands said with a pause between each. */
export interface StepText {
  label: string;
  where: string;
  read: string | string[];
}

export const STEP_TEXT: Record<EnrolStep, StepText> = {
  "quiet-close": {
    label: "Quiet, close",
    where: "Somewhere quiet, close to the microphone, in your normal voice.",
    read: "Every morning I open Desk and look at the board before anything else. Atlas tells me what failed overnight, and Juno has usually picked up the tickets nobody claimed. I read the summaries, answer the questions waiting for me, and move the cards that are done. Then I make a coffee, sit back, and ask what’s most urgent today.",
  },
  "quiet-far": {
    label: "Quiet, arm’s length",
    where: "Still somewhere quiet, now at arm’s length from the microphone.",
    read: "When a review comes back with changes, I ask the agent to explain them in plain words. Sometimes the fix is small: a missing test, a name that reads badly, a step that was skipped. Other times it needs a longer talk about what the code should really do. Either way, I’d rather hear it now than find out next week.",
  },
  commands: {
    label: "Commands",
    where: "As you’d talk to Desk: short commands, with a pause between each.",
    read: [
      "What’s on my board today?",
      "Read me the last message.",
      "Stop.",
      "Atlas, what failed overnight?",
      "Move that card to done.",
      "Who’s working on the release?",
      "Remind me at four o’clock.",
      "Say that again, more slowly.",
      "Thanks, that’s all for now.",
    ],
  },
  "room-close": {
    label: "Room, close",
    where:
      "In the room as it usually is — noise and other people included — close to the microphone.",
    read: "The office is never quite quiet. Someone is on a call, the printer starts up, and a delivery arrives just as I sit down. Desk should still hear me clearly over all of it. So I talk the way I always do, not louder and not slower, and tell it which tickets to look at first and which can wait until tomorrow.",
  },
  "room-far": {
    label: "Room, arm’s length",
    where: "In the room as it usually is, at arm’s length.",
    read: "From across the desk I can still ask for what I need. Find the message Sam sent about the invoices, read me the important part, and draft a short, friendly reply. If the meeting moves to the afternoon, put it in my calendar and tell the team. And when the build finishes, let me know whether everything passed, and what didn’t.",
  },
  headset: {
    label: "Headset",
    where: "On your headset: choose it as the microphone above, then record.",
    read: "With the headset on, my voice sounds a little different, closer and drier. Desk should know it just the same. I ask about the deploy that’s running, which machine it’s on, and how long it has left. If anything goes wrong, I want to hear about it straight away, with a sentence or two on what to do next.",
  },
};

/** The licence of the voiceprint model, credited where it's used. */
const CC_BY = "https://creativecommons.org/licenses/by/4.0/";

/** The steps every voiceprint needs. */
const REQUIRED: EnrolStep[] = [
  "quiet-close",
  "quiet-far",
  "commands",
  "room-close",
  "room-far",
];

/** The steps to take: the five every voiceprint needs, then the headset's
 *  when there's another microphone to take it on (and it isn't skipped). */
export const enrolSteps = (inputs: number, skipHeadset = false): EnrolStep[] =>
  inputs > 1 && !skipHeadset ? [...REQUIRED, "headset"] : REQUIRED;

export type Kept = Partial<Record<EnrolStep, number>>;

/** The first of `steps` not kept yet, or null when every one is. */
export const nextStep = (steps: EnrolStep[], kept: Kept): EnrolStep | null =>
  steps.find((s) => kept[s] === undefined) ?? null;

/** Whether every step a voiceprint needs is kept. */
export const canFinish = (kept: Kept): boolean =>
  REQUIRED.every((s) => kept[s] !== undefined);

/** `["a", "b", "c"]` as "a, b and c". */
const joined = (names: string[]): string =>
  names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
    : (names[0] ?? "");

/** When a voiceprint was made, from how much speech, on which microphones. */
export const taughtLine = (print: VoiceprintSummary): string => {
  const seconds = Math.round(print.steps.reduce((n, s) => n + s.seconds, 0));
  const mics = [
    ...new Set(
      print.steps.map((s) => s.device).filter((d): d is string => !!d),
    ),
  ];
  const date = new Date(print.made * 1000).toLocaleDateString();
  return `Taught ${date}, from ${seconds} seconds of speech${mics.length ? ` on ${joined(mics)}` : ""}.`;
};

type Doing = "ready" | "preparing" | "recording" | "finishing";
type Said =
  | { kind: "kept"; seconds: number }
  | { kind: "refused"; why: string }
  | { kind: "stopped" }
  | { kind: "failed"; why: string };

/** Teaching Desk the person's voice, step by step. Every Cancel or new
 *  start makes what's still on its way from before count for nothing; Stop
 *  ends only the step being recorded. */
const useEnrolment = (onMade: (print: VoiceprintSummary) => void) => {
  const [on, setOn] = useState(false);
  const [kept, setKept] = useState<Kept>({});
  const [skipHeadset, setSkipHeadset] = useState(false);
  const [doing, setDoing] = useState<Doing>("ready");
  const [said, setSaid] = useState<Said | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const turn = useRef(0);
  const prepared = useRef(false);
  const live = useRef(false);
  live.current = on;

  useEffect(
    () => () => {
      turn.current++;
      if (live.current) void enrolCancel().catch(() => undefined);
    },
    [],
  );

  // The model's download, shown only while it's what's awaited.
  useEffect(() => {
    if (doing !== "preparing") return;
    return subscribe(
      onVoiceState((s) => s.state === "downloading" && setProgress(s.progress)),
    );
  }, [doing]);

  const reset = (next: boolean) => {
    turn.current++;
    setOn(next);
    setKept({});
    setSkipHeadset(false);
    setDoing("ready");
    setSaid(null);
    setProgress(null);
  };

  const start = () => {
    prepared.current = false;
    void enrolCancel().catch(() => undefined);
    reset(true);
  };

  const cancel = () => {
    void enrolCancel().catch(() => undefined);
    reset(false);
  };

  const stop = () => void enrolStop().catch(() => undefined);

  const record = async (step: EnrolStep) => {
    const mine = ++turn.current;
    const current = () => mine === turn.current;
    setSaid(null);
    if (!prepared.current) {
      setDoing("preparing");
      try {
        await enrolPrepare();
      } catch (e) {
        if (current()) {
          setDoing("ready");
          setSaid({ kind: "failed", why: String(e) });
        }
        return;
      }
      if (!current()) return;
      prepared.current = true;
    }
    setDoing("recording");
    try {
      const seconds = await enrolStep(step);
      if (!current()) return;
      setKept((k) => ({ ...k, [step]: seconds }));
      setSaid({ kind: "kept", seconds });
    } catch (e) {
      if (current())
        setSaid(
          String(e) === "cancelled"
            ? { kind: "stopped" }
            : { kind: "refused", why: String(e) },
        );
    }
    if (current()) setDoing("ready");
  };

  const finish = async () => {
    const mine = ++turn.current;
    setDoing("finishing");
    setSaid(null);
    try {
      const print = await enrolFinish();
      if (mine !== turn.current) return;
      reset(false);
      onMade(print);
    } catch (e) {
      if (mine !== turn.current) return;
      setDoing("ready");
      setSaid({ kind: "failed", why: String(e) });
    }
  };

  return {
    on,
    kept,
    skipHeadset,
    setSkipHeadset,
    doing,
    said,
    progress,
    start,
    cancel,
    stop,
    record,
    finish,
  };
};

/** What the person last heard about the steps, said as it changes. */
function Status({
  doing,
  said,
  progress,
}: {
  doing: Doing;
  said: Said | null;
  progress: number | null;
}) {
  if (doing === "preparing")
    return (
      <>
        {progress === null
          ? "Getting ready…"
          : `Fetching the voiceprint model… ${Math.round(progress * 100)}%`}
      </>
    );
  if (doing === "recording") return <>Recording — read it aloud now.</>;
  if (doing === "finishing") return <>Making your voiceprint…</>;
  if (!said) return null;
  if (said.kind === "kept")
    return (
      <span className="state-done">
        Kept: {Math.round(said.seconds)} seconds of your voice.
      </span>
    );
  if (said.kind === "stopped")
    return <>Stopped. Record the step again when you’re ready.</>;
  return <span className="state-blocked">{said.why}</span>;
}

function Tick() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden="true"
    >
      <path d="M1.5 5.2 4 7.5 8.5 2.5" />
    </svg>
  );
}

/** The steps, the one being taken, and what to do about it. */
function Enrolment({ enrol }: { enrol: ReturnType<typeof useEnrolment> }) {
  const devices = useAudioDevices();
  const input = useSettings((s) => s.audio.input);
  const steps = enrolSteps(devices.inputs.length, enrol.skipHeadset);
  const now = nextStep(steps, enrol.kept);
  const busy = enrol.doing !== "ready";
  const text = now && STEP_TEXT[now];
  return (
    <div className="prov-list">
      <div className="enrol">
        <ol className="voice-steps enrol-steps" aria-label="Steps">
          {steps.map((s) => {
            const done = enrol.kept[s] !== undefined;
            return (
              <li
                key={s}
                className={done ? "done" : s === now ? "now" : undefined}
                aria-current={s === now ? "step" : undefined}
              >
                {done && <Tick />}
                {STEP_TEXT[s].label}
                {done && <span className="sr-only"> (kept)</span>}
              </li>
            );
          })}
        </ol>
        {text ? (
          <>
            <span className="card-text">
              <b>{text.label}</b>
              <span>{text.where}</span>
              {now === "headset" && (
                <span className="small faint">
                  Records from {chosenLabel(devices.inputs, input)}.
                </span>
              )}
            </span>
            {typeof text.read === "string" ? (
              <p className="enrol-passage">{text.read}</p>
            ) : (
              <ul className="enrol-passage enrol-commands">
                {text.read.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <span className="card-text">
            <b>Every step is taken</b>
            <span>Finish, and Desk makes your voiceprint.</span>
          </span>
        )}
        {enrol.doing === "recording" && (
          <>
            <Countdown seconds={ENROL_SECONDS} />
            <LevelMeter />
          </>
        )}
        <p className="small" aria-live="polite">
          <Status
            doing={enrol.doing}
            said={enrol.said}
            progress={enrol.progress}
          />
        </p>
        <div className="enrol-actions">
          {now && enrol.doing !== "recording" && (
            <button
              type="button"
              className="btn btn-signal"
              disabled={busy}
              onClick={() => void enrol.record(now)}
            >
              {enrol.said?.kind === "refused" ? "Read it again" : "Record"}
            </button>
          )}
          {enrol.doing === "recording" && (
            <button type="button" className="btn" onClick={enrol.stop}>
              Stop
            </button>
          )}
          {now === "headset" && !busy && (
            <button
              type="button"
              className="btn"
              onClick={() => enrol.setSkipHeadset(true)}
            >
              Skip
            </button>
          )}
          <button
            type="button"
            className={now ? "btn" : "btn btn-signal"}
            disabled={busy || !canFinish(enrol.kept)}
            onClick={() => void enrol.finish()}
          >
            Finish
          </button>
          <button type="button" className="btn" onClick={enrol.cancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/** Settings › Voice's Only my voice: teaching Desk the person's voice, so
 *  in a noisy room it listens only to them; what it knows; forgetting it. */
export function OnlyMyVoice() {
  const [print, setPrint] = useState<VoiceprintSummary | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const switchOff = (why: string) => {
    if (!useSettings.getState().audio.onlyMyVoice) return;
    setAudio({ onlyMyVoice: false });
    setNote(why);
  };
  const enrol = useEnrolment((made) => {
    setPrint(made);
    switchOff(
      "Only my voice was switched off: test your room again with your new voiceprint.",
    );
  });

  useEffect(() => {
    let live = true;
    voiceprint().then(
      (p) => live && setPrint(p ?? null),
      (e: unknown) => live && setProblem(String(e)),
    );
    return () => {
      live = false;
    };
  }, []);

  const forget = async () => {
    setForgetting(false);
    setProblem(null);
    try {
      await forgetVoiceprint();
      setPrint(null);
      switchOff("Only my voice was switched off, as Desk no longer knows your voice.");
    } catch (e) {
      setProblem(String(e));
    }
  };

  return (
    <section className="prov-section" aria-label="Only my voice">
      <h2 className="field-label">Only my voice</h2>
      {enrol.on ? (
        <Enrolment enrol={enrol} />
      ) : (
        <div className="prov-list">
          <div className="setting-card">
            <span className="card-text">
              {print ? (
                <>
                  <b>Desk knows your voice</b>
                  <span>{taughtLine(print)}</span>
                </>
              ) : (
                <>
                  <b>Listen only to you</b>
                  <span>
                    In a noisy room, Desk can listen only to you. Teach it your
                    voice by reading a few short passages aloud — about three
                    minutes. Your voice stays on this computer.
                  </span>
                </>
              )}
            </span>
            {print ? (
              <span className="enrol-actions">
                <button type="button" className="btn" onClick={enrol.start}>
                  Teach again
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setForgetting(true)}
                >
                  Forget my voice
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="btn btn-signal"
                onClick={enrol.start}
              >
                Teach Desk your voice
              </button>
            )}
          </div>
        </div>
      )}
      {print && !enrol.on && (
        <TestRoom
          print={print}
          onRoom={(room) =>
            setPrint(
              (p) =>
                p && {
                  ...p,
                  rooms: [...p.rooms.filter((r) => r.device !== room.device), room],
                },
            )
          }
        />
      )}
      {note && !enrol.on && (
        <p className="small faint" role="status">
          {note}
        </p>
      )}
      {forgetting && !enrol.on && (
        <div
          className="memory-confirm"
          role="alertdialog"
          aria-label="Forget your voice"
        >
          <span className="small">
            Forget your voice? Desk deletes the voiceprint and the recordings it
            was made from.
          </span>
          <span className="field-row">
            <button
              type="button"
              className="btn btn-sm btn-blocked"
              onClick={() => void forget()}
            >
              Forget
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setForgetting(false)}
            >
              Keep
            </button>
          </span>
        </div>
      )}
      {problem && <p className="small state-blocked">{problem}</p>}
      <p className="small faint">
        Desk’s voiceprint model is WeSpeaker’s CAM++, trained on VoxCeleb and
        converted by sherpa-onnx, used under{" "}
        <button
          type="button"
          className="link small"
          onClick={() => openUrl(CC_BY)}
        >
          CC BY 4.0
        </button>
        .
      </p>
    </section>
  );
}
