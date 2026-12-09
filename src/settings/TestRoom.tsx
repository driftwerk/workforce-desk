import { useEffect, useRef, useState } from "react";
import { subscribe } from "../platform";
import { SwitchRow } from "../ui/SwitchRow";
import {
  ROOM_QUIET_SECONDS,
  ROOM_ROUND_SECONDS,
  ROOM_TRIALS,
  enrolPrepare,
  onVoiceState,
  pausedLine,
  roomCancel,
  roomFinish,
  roomPart,
  roomStop,
  type AudioDevice,
  type Counted,
  type RoomSummary,
  type RoomVerdict,
  type VoiceprintSummary,
} from "../voice/api";
import { suggest } from "../voice/suggest";
import { LevelMeter, useAudioDevices } from "./Audio";
import { Countdown } from "./Countdown";
import { setAudio, useSettings } from "./store";

/** What the person reads aloud in a round: short commands, as they'd talk to
 *  Desk, with a pause between each. */
export const ROOM_COMMANDS = [
  "What’s on my board today?",
  "Read me the last message.",
  "Stop.",
  "Atlas, what failed overnight?",
  "Move that card to done.",
  "Who’s working on the release?",
  "Remind me at four o’clock.",
  "Say that again, more slowly.",
  "Open the pull request.",
  "Yes, go ahead.",
  "Thanks, that’s all for now.",
  "Juno, which tickets are unassigned?",
  "How long is the deploy going to take?",
  "No, not that one.",
  "Show me what changed this morning.",
  "Pause the build.",
];

/** A rate as the card says it: 0%, 0.7%, 12%. */
export const percent = (fraction: number): string => {
  const p = fraction * 100;
  if (p === 0) return "0%";
  return `${p < 10 ? Math.round(p * 10) / 10 : Math.round(p)}%`;
};

/** Errors out of trials, with how bad it could still be. */
export const counted = (c: Counted): string =>
  c.trials === 0
    ? "nothing to measure"
    : `${c.errors} of ${c.trials} (${percent(c.errors / c.trials)}, could be up to ${percent(c.upper)})`;

/** The microphone in use: the one chosen, else the system's. */
export const inputNow = (
  inputs: AudioDevice[],
  chosen: { id: string; name: string } | null,
): AudioDevice | null =>
  (chosen
    ? (inputs.find((d) => d.id === chosen.id) ??
      inputs.find((d) => d.name === chosen.name))
    : undefined) ??
  inputs.find((d) => d.isDefault) ??
  null;

/** What a result comes to, in the person's words. */
export const headline = (v: RoomVerdict): string => {
  if (v.passed) return "Your room passed: Desk gets at least 99% right here.";
  if (v.missed.trials < ROOM_TRIALS)
    return `Desk heard you in only ${v.missed.trials} stretches of speech. It needs ${ROOM_TRIALS} to be sure. Read another round.`;
  const missed = v.missed.errors / v.missed.trials > 0.01;
  const answered =
    v.accepted.trials > 0 && v.accepted.errors / v.accepted.trials > 0.01;
  if (missed && answered)
    return "Desk missed you and answered other people too often to be sure in this room.";
  if (missed) return "Desk missed you too often to be sure in this room.";
  if (answered)
    return "Desk answered other people too often to be sure in this room.";
  return "Desk couldn’t measure this room well enough to be sure.";
};

/** The numbers behind a result, line by line. */
export function Result({ room }: { room: RoomSummary }) {
  const v = room.verdict;
  const inputs = useAudioDevices("off").inputs;
  const pushOnly = useSettings((s) => s.audio.pushToTalkOnly);
  const tips = suggest(v, room.device, inputs, pushOnly);
  const date = new Date(room.made * 1000).toLocaleDateString();
  return (
    <div className="room-result" aria-label="Test result">
      <span className={v.passed ? "state-done" : "state-blocked"}>
        {headline(v)}
      </span>
      <ul className="room-lines">
        <li>
          <b>Missed you:</b> {counted(v.missed)}
          <span className="small faint">
            {" "}
            · your voice: {v.missed.trials} stretches
          </span>
        </li>
        <li>
          <b>Answered someone else:</b> {counted(v.accepted)}
          <span className="small faint">
            {" "}
            · people in your room: {v.roomVoices}, Desk’s reference voices:{" "}
            {v.referenceVoices}
          </span>
        </li>
        {v.overlap && (
          <li>
            <b>Missed you over other voices:</b> {counted(v.overlap)}
          </li>
        )}
        {(v.missedShort.trials > 0 || v.acceptedShort.trials > 0) && (
          <li>
            <b>Short commands, under a second:</b> missed{" "}
            {counted(v.missedShort)}; answered someone else{" "}
            {counted(v.acceptedShort)}
          </li>
        )}
      </ul>
      {tips.length > 0 && (
        <ul className="room-lines room-tips" aria-label="What would help">
          {tips.map((t) => (
            <li key={t.text}>
              {t.text}
              {t.action === "push-to-talk" && (
                <>
                  {" "}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setAudio({ pushToTalkOnly: true })}
                  >
                    Turn on Push to talk only
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {v.missedShort.trials < 10 && (
        <span className="small faint">
          Desk heard you say too few commands under a second to be sure of
          them, so it won’t act on one said alone.
        </span>
      )}
      {v.roomVoices === 0 && (
        <span className="small faint">
          Nobody spoke while Desk listened to the room, so only Desk’s
          reference voices were used for other people.
        </span>
      )}
      <span className="small faint">
        Tested on {room.device}, {date}.
      </span>
    </div>
  );
}

type Doing = "ready" | "preparing" | "recording" | "measuring";
type Said =
  | { kind: "heard"; part: "quiet" | "read"; trials: number }
  | { kind: "stopped" }
  | { kind: "failed"; why: string };

/** Test my room, part by part. Every Cancel or new start makes what's still
 *  on its way from before count for nothing; Stop ends only the part being
 *  recorded. */
const useRoomTest = (onDone: (room: RoomSummary) => void) => {
  const [on, setOn] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const [rounds, setRounds] = useState(0);
  const [trials, setTrials] = useState(0);
  const [doing, setDoing] = useState<Doing>("ready");
  const [said, setSaid] = useState<Said | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [seconds, setSeconds] = useState(ROOM_QUIET_SECONDS);
  const turn = useRef(0);
  const prepared = useRef(false);
  const live = useRef(false);
  live.current = on;

  useEffect(
    () => () => {
      turn.current++;
      if (live.current) void roomCancel().catch(() => undefined);
    },
    [],
  );

  useEffect(() => {
    if (doing !== "preparing") return;
    return subscribe(
      onVoiceState((s) => s.state === "downloading" && setProgress(s.progress)),
    );
  }, [doing]);

  const reset = (next: boolean) => {
    turn.current++;
    setOn(next);
    setQuiet(false);
    setRounds(0);
    setTrials(0);
    setDoing("ready");
    setSaid(null);
    setProgress(null);
  };

  const start = () => {
    void roomCancel().catch(() => undefined);
    reset(true);
  };

  const cancel = () => {
    void roomCancel().catch(() => undefined);
    reset(false);
  };

  const stop = () => void roomStop().catch(() => undefined);

  const record = async (part: "quiet" | "read") => {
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
    setSeconds(part === "quiet" ? ROOM_QUIET_SECONDS : ROOM_ROUND_SECONDS);
    setDoing("recording");
    try {
      const heard = await roomPart(part);
      if (!current()) return;
      if (part === "quiet") setQuiet(true);
      else {
        setRounds((n) => n + 1);
        setTrials(heard.trials);
      }
      setSaid({ kind: "heard", part, trials: heard.trials });
    } catch (e) {
      if (current())
        setSaid(
          String(e) === "cancelled"
            ? { kind: "stopped" }
            : { kind: "failed", why: String(e) },
        );
    }
    if (current()) setDoing("ready");
  };

  const measure = async () => {
    const mine = ++turn.current;
    setDoing("measuring");
    setSaid(null);
    try {
      const room = await roomFinish();
      if (mine !== turn.current) return;
      reset(false);
      onDone(room);
    } catch (e) {
      if (mine !== turn.current) return;
      setDoing("ready");
      setSaid({ kind: "failed", why: String(e) });
    }
  };

  return {
    on,
    quiet,
    rounds,
    trials,
    doing,
    said,
    progress,
    seconds,
    start,
    cancel,
    stop,
    record,
    measure,
  };
};

function Status({
  test,
}: {
  test: ReturnType<typeof useRoomTest>;
}) {
  const { doing, said, progress } = test;
  if (doing === "preparing")
    return (
      <>
        {progress === null
          ? "Getting ready…"
          : `Fetching the voiceprint model… ${Math.round(progress * 100)}%`}
      </>
    );
  if (doing === "recording")
    return test.quiet ? (
      <>Recording — read the commands aloud now.</>
    ) : (
      <>Recording — stay quiet, and let the room be as it usually is.</>
    );
  if (doing === "measuring") return <>Measuring your room…</>;
  if (!said) return null;
  if (said.kind === "heard")
    return said.part === "read" ? (
      <span className="state-done">
        Heard you in {said.trials} of the {ROOM_TRIALS} stretches Desk needs.
      </span>
    ) : (
      <span className="state-done">Heard the room.</span>
    );
  if (said.kind === "stopped")
    return <>Stopped. Record the part again when you’re ready.</>;
  return <span className="state-blocked">{said.why}</span>;
}

/** The two parts, the one being taken, and what to do about it. */
function Testing({
  test,
  device,
}: {
  test: ReturnType<typeof useRoomTest>;
  device: string;
}) {
  const busy = test.doing !== "ready";
  const enough = test.trials >= ROOM_TRIALS;
  return (
    <div className="prov-list">
      <div className="enrol">
        <ol className="voice-steps enrol-steps" aria-label="Steps">
          <li
            className={test.quiet ? "done" : "now"}
            aria-current={test.quiet ? undefined : "step"}
          >
            Stay quiet
            {test.quiet && <span className="sr-only"> (heard)</span>}
          </li>
          <li
            className={enough ? "done" : test.quiet ? "now" : undefined}
            aria-current={test.quiet && !enough ? "step" : undefined}
          >
            Read these aloud
            {test.rounds > 0 && ` (${test.trials} of ${ROOM_TRIALS})`}
          </li>
        </ol>
        {test.quiet ? (
          <>
            <span className="card-text">
              <b>Read these aloud</b>
              <span>
                As you’d talk to Desk, with a pause between each. A round takes{" "}
                {ROOM_ROUND_SECONDS} seconds; Desk keeps asking for another
                until it has heard you {ROOM_TRIALS} times, so it can be sure.
              </span>
            </span>
            <ul className="enrol-passage enrol-commands">
              {ROOM_COMMANDS.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </>
        ) : (
          <span className="card-text">
            <b>Stay quiet</b>
            <span>
              Say nothing for {ROOM_QUIET_SECONDS} seconds while Desk listens to
              the room on {device}. Let it be as it usually is, with other
              people talking if they usually are.
            </span>
          </span>
        )}
        {test.doing === "recording" && (
          <>
            <Countdown key={test.rounds} seconds={test.seconds} />
            <LevelMeter />
          </>
        )}
        <p className="small" aria-live="polite">
          <Status test={test} />
        </p>
        <div className="enrol-actions">
          {test.doing !== "recording" && (
            <button
              type="button"
              className={test.quiet && enough ? "btn" : "btn btn-signal"}
              disabled={busy}
              onClick={() => void test.record(test.quiet ? "read" : "quiet")}
            >
              {test.quiet
                ? test.rounds > 0
                  ? "Read another round"
                  : "Record a round"
                : "Record the room"}
            </button>
          )}
          {test.doing === "recording" && (
            <button type="button" className="btn" onClick={test.stop}>
              Stop
            </button>
          )}
          {test.quiet && (
            <button
              type="button"
              className={enough ? "btn btn-signal" : "btn"}
              disabled={busy || test.rounds === 0}
              onClick={() => void test.measure()}
            >
              Measure my room
            </button>
          )}
          <button type="button" className="btn" onClick={test.cancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/** Settings › Voice › Only my voice, once Desk knows the voice: how well it
 *  hears only the person on the microphone in use, measured; and the switch,
 *  which waits for that to pass. */
export function TestRoom({
  print,
  onRoom,
}: {
  print: VoiceprintSummary;
  onRoom: (room: RoomSummary) => void;
}) {
  const devices = useAudioDevices();
  const input = useSettings((s) => s.audio.input);
  const on = useSettings((s) => s.audio.onlyMyVoice);
  const test = useRoomTest(onRoom);
  const device = inputNow(devices.inputs, input)?.name ?? null;
  const room = print.rooms.find((r) => r.device === device) ?? null;
  const passed = room?.verdict.passed === true;
  const paused = on && !passed;
  return (
    <>
      {test.on ? (
        <Testing test={test} device={device ?? "this microphone"} />
      ) : (
        <div className="prov-list">
          <div className="setting-card room-card">
            <span className="card-text">
              <b>Test my room</b>
              <span>
                {room
                  ? `Last measured on ${room.device}.`
                  : `Desk measures how well it hears only you${device ? ` on ${device}` : ""}, with the room as it is now. It takes a few minutes of reading aloud.`}
              </span>
            </span>
            <button
              type="button"
              className={passed ? "btn" : "btn btn-signal"}
              disabled={device === null}
              onClick={test.start}
            >
              {room ? "Test again" : "Test my room"}
            </button>
          </div>
          {room && <Result room={room} />}
        </div>
      )}
      <SwitchRow
        label="Only my voice"
        sub={
          passed
            ? `Desk listens only to you on ${device}.`
            : `Desk turns this on only when it gets at least 99% right in your room. Test your room${device ? ` on ${device}` : ""} first.`
        }
        on={on}
        disabled={!passed && !on}
        onChange={(onlyMyVoice) => setAudio({ onlyMyVoice })}
      />
      {paused && (
        <p className="small state-blocked" role="status">
          {pausedLine({
            state: "paused",
            device,
            why: "not-tested",
            tried: room?.verdict ?? null,
          })}
        </p>
      )}
    </>
  );
}
