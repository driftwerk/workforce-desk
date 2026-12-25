import { useEffect, useState, type ReactNode } from "react";
import { copyVoiceTrial, followVoiceTrial, removeVoiceModels, startVoiceTrial, stopVoiceTrial, type TrialRun, type VoiceTrial as Trial } from "../native";
import { Bar, Button } from "../ui";

const RUNNING: Record<TrialRun, string> = {
  fetch: "Fetching the voice models. Leave Desk open.",
  speed: "Timing the voice models. Leave Desk open.",
  sound: "The sound test is running. Now lock the phone, or play music in another app.",
};

const megabytes = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`;

/** What a call to the native side was refused with. */
const refusal = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Times Desk's voice models on this phone, and tries its sound for a while. */
export function VoiceTrial() {
  const [trial, setTrial] = useState<Trial | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const attempt = (call: Promise<void>): Promise<void> => {
    setProblem(null);
    return call.catch((e: unknown) => setProblem(refusal(e)));
  };
  useEffect(() => {
    void followVoiceTrial(setTrial).catch((e: unknown) => setProblem(refusal(e)));
  }, []);
  const found = trial ? [trial.speed, trial.sound].filter(Boolean).join("\n") : "";
  useEffect(() => setCopied(false), [found]);
  const wrong = problem ?? trial?.problem;
  return (
    <main className="screen">
      <Bar title="Voice trial" />
      <p className="muted">Measures how fast Desk’s voice models run on this iPhone, and whether its sound keeps going. What it hears stays here, and isn’t kept.</p>
      {wrong && (
        <p className="problem" role="alert">
          {wrong}
        </p>
      )}
      {trial && <Steps trial={trial} start={(run) => void attempt(startVoiceTrial(run))} stop={() => void attempt(stopVoiceTrial())} remove={() => void attempt(removeVoiceModels())} />}
      {found && (
        <section className="group">
          <h2 className="heading">What it found</h2>
          <Button onPress={() => void attempt(copyVoiceTrial().then(() => setCopied(true)))}>{copied ? "Copied" : "Copy"}</Button>
          <pre className="command">{found}</pre>
        </section>
      )}
    </main>
  );
}

function Steps({ trial, start, stop, remove }: { trial: Trial; start: (run: TrialRun) => void; stop: () => void; remove: () => void }) {
  if (trial.running)
    return (
      <Step title={RUNNING[trial.running]}>
        {trial.running === "fetch" && (
          <p className="muted">
            {megabytes(trial.fetched)} of {megabytes(trial.missing)}. Each model is checked and unpacked as it comes.
          </p>
        )}
        <Button onPress={stop}>Stop</Button>
      </Step>
    );
  if (trial.missing > 0)
    return (
      <Step title={`The voice models are ${megabytes(trial.missing)} to fetch`}>
        <p className="muted">Use Wi-Fi. They take about 1 GB on the phone, and you can remove them here afterwards.</p>
        <Button kind="main" onPress={() => start("fetch")}>
          Fetch {megabytes(trial.missing)}
        </Button>
      </Step>
    );
  return (
    <>
      <Step title="1. Speed">
        <p className="muted">Takes a few minutes. Leave Desk open and don’t lock the phone.</p>
        <Button kind="main" onPress={() => start("speed")}>
          Time the models
        </Button>
      </Step>
      <Step title="2. Sound">
        <p className="muted">Takes 15 minutes, and speaks once a minute. Once it starts, lock the phone and play music in another app.</p>
        <Button kind="main" onPress={() => start("sound")}>
          Start the sound test
        </Button>
      </Step>
      <Button kind="danger" onPress={remove}>
        Remove the voice models
      </Button>
    </>
  );
}

const Step = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="card group">
    <b>{title}</b>
    {children}
  </section>
);
