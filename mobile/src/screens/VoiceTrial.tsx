import { useEffect, useState, type ReactNode } from "react";
import {
  copyVoiceTrial,
  followVoiceTrial,
  openSettings,
  removeVoiceTrial,
  startVoiceTrial,
  stopVoiceTrial,
  type TrialRun,
  type VoiceTrial as Trial,
} from "../native";
import { Bar, Button } from "../ui";

const megabytes = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`;
const minutes = (n: number): string => (n === 1 ? "1 minute" : `${n} minutes`);

/** What a call to the native side was refused with. */
const refusal = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const sentence = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/** How each run in `notes` ended, in the words the trial keeps. */
const ends = (notes: string): string[] => [...notes.matchAll(/^End: (.*)$/gm)].map((end) => end[1]!);
export const FINISHED = "finished";
export const STOPPED = "stopped by hand";
export const CUT_SHORT = "the app closed before this finished";

type Step = TrialRun | "cut" | "over";

/** What the person does next. A timing that iOS cut short isn't asked for
 *  again: it would be cut short again. */
const nextOf = ({ missing, speed, sound }: Trial): Step => {
  if (missing > 0) return "fetch";
  if (ends(speed).every((how) => how === STOPPED)) return "speed";
  const last = ends(sound).at(-1);
  return last === FINISHED ? "over" : last === CUT_SHORT ? "cut" : "sound";
};

/** Tries Desk's voice on this phone, a step at a time. */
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
  const start = (run: TrialRun, mobileData = false) => void attempt(startVoiceTrial(run, mobileData));
  const toSend = trial !== null && ["cut", "over"].includes(nextOf(trial));
  return (
    <main className="screen">
      <Bar title="Voice trial" />
      <p className="muted">Finds out how well Desk can talk with you on this iPhone. What the microphone hears stays on the phone, and isn’t kept.</p>
      {wrong && (
        <p className="problem" role="alert">
          {sentence(wrong)}
        </p>
      )}
      {wrong?.includes("allowed to use the microphone") && <Button onPress={() => void openSettings()}>Open the iPhone’s Settings</Button>}
      {trial && (trial.running ? <Running trial={trial} run={trial.running} stop={() => void attempt(stopVoiceTrial())} /> : <Next trial={trial} copied={copied} start={start} />)}
      {found && !trial?.running && (
        <section className="group">
          <h2 className="heading">Results</h2>
          <Button kind={toSend ? "main" : "plain"} onPress={() => void attempt(copyVoiceTrial().then(() => setCopied(true)))}>
            {copied ? "Copied. Now paste them into a message" : "Copy the results"}
          </Button>
          <pre className="command">{found}</pre>
        </section>
      )}
      {trial?.holds && !trial.running && (
        <Button kind="danger" onPress={() => void attempt(removeVoiceTrial())}>
          Remove the voice models
        </Button>
      )}
    </main>
  );
}

function Running({ trial, run, stop }: { trial: Trial; run: TrialRun; stop: () => void }) {
  return (
    <>
      {run === "fetch" && (
        <Card title="Fetching the voice models">
          <p className="muted">
            {megabytes(trial.fetched)} of {megabytes(trial.missing)}. Keep Desk open.
          </p>
        </Card>
      )}
      {run === "speed" && (
        <Card title="Timing the voice models">
          <p className="muted">This takes several minutes. Keep Desk open, and don’t lock the phone.</p>
        </Card>
      )}
      {run === "sound" &&
        (trial.minutesLeft === null ? (
          <Card title="Say a few words">
            <p className="muted">If the iPhone asks, allow the microphone. Then keep Desk open until it tells you the microphone works.</p>
          </Card>
        ) : (
          <Card title="The microphone works">
            <p>Now play music in another app. Then lock the phone, and leave it nearby.</p>
            <p className="muted">{minutes(trial.minutesLeft)} left. Desk speaks about once a minute. Say a few words now and then too. Come back here when it’s over.</p>
          </Card>
        ))}
      <Button onPress={stop}>Stop</Button>
    </>
  );
}

function Next({ trial, copied, start }: { trial: Trial; copied: boolean; start: (run: TrialRun, mobileData?: boolean) => void }) {
  const size = megabytes(trial.missing);
  const timeAgain = <Button onPress={() => start("speed")}>Time the voice models again</Button>;
  switch (nextOf(trial)) {
    case "fetch":
      return trial.mobileData ? (
        <Card title="You’re on mobile data">
          <p className="muted">The voice models are {size}. Connect to Wi-Fi first, unless you want to use your mobile data for them.</p>
          <Button kind="main" onPress={() => start("fetch")}>
            I’m on Wi-Fi now
          </Button>
          <Button onPress={() => start("fetch", true)}>Use {size} of mobile data</Button>
        </Card>
      ) : (
        <Card title="Step 1 of 3: fetch the voice models">
          <p className="muted">They are {size}, and take about 1 GB on the phone. You can remove them here afterwards.</p>
          <Button kind="main" onPress={() => start("fetch")}>
            Fetch {size}
          </Button>
        </Card>
      );
    case "speed":
      return (
        <Card title="Step 2 of 3: time the voice models">
          <p className="muted">This takes several minutes. Keep Desk open, and don’t lock the phone.</p>
          <Button kind="main" onPress={() => start("speed")}>
            Start the timing
          </Button>
        </Card>
      );
    case "sound":
      return (
        <>
          <Card title="Step 3 of 3: try the sound">
            <p className="muted">The microphone listens for 15 minutes, and nothing it hears is kept. Desk tells you when to play music and lock the phone.</p>
            <Button kind="main" onPress={() => start("sound")}>
              Start the sound test
            </Button>
          </Card>
          {timeAgain}
        </>
      );
    case "cut":
      return (
        <>
          <Card title="The sound test was cut short">
            <p className="muted">The iPhone closed Desk before the test was over. Copy the results below and send them first: they help find out why. Then you can try again.</p>
          </Card>
          {copied && <Button onPress={() => start("sound")}>Do the sound test again</Button>}
        </>
      );
    case "over":
      return (
        <>
          <Card title="It’s over">
            <p className="muted">Copy the results below, and send them. Then remove the voice models here, before the next update of Desk.</p>
          </Card>
          {timeAgain}
          <Button onPress={() => start("sound")}>Do the sound test again</Button>
        </>
      );
  }
}

const Card = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="card group">
    <b>{title}</b>
    {children}
  </section>
);
