import { useEffect, useState, type ReactNode } from "react";
import { dayName } from "../../../src/floor/time";
import { PASSAGES, ROOM_COMMANDS, counted } from "../../../src/voice/reading";
import { useChange } from "../change";
import { FetchVoice } from "../FetchVoice";
import { Icon } from "../icons";
import {
  callOffVoice,
  finishTeaching,
  finishTesting,
  goingOn,
  isAt,
  partAfter,
  passes,
  startTeaching,
  startTesting,
  stepAfter,
  stopRecording,
  teach,
  TEACHES,
  test,
  useMyVoice,
  type Said,
} from "../myVoice";
import { partWords, setupWords, SPOTS, TEACH_WORDS, titled, verdictWords } from "../myVoiceWords";
import { forgetVoice, openSettings, placePhone, removeModels, wantMyVoice, type MyVoice as Mine, type Spot } from "../native";
import { setOf, useSpeech } from "../speech";
import { runningIn, useSpoken } from "../spoken";
import { PAUSES } from "../talkWords";
import { Bar, Button, Foot, Problem, readHeading, Sheet, useStepRead } from "../ui";
import { sizeWords } from "../words";

const IN_USE = "End your conversation first: the microphone is in it.";
const NOT_FORGOTTEN = "Desk couldn’t forget all of it. Unlock the phone, then try again.";

/** The day of `at`, within a sentence. */
const on = (at: number): string => dayName(new Date(at * 1000).toISOString()).replace(/^(Today|Yesterday)$/, (day) => day.toLowerCase());

/** Teaching Desk the person's voice, testing it where the phone is, and what
 *  came of that. */
export function MyVoice() {
  const known = useMyVoice();
  const speech = useSpeech((s) => s.speech);
  const { mine, said } = known;
  const going = goingOn(known);
  useEffect(() => stopRecording, []);
  const isHere = (["talk", "myVoice"] as const).every((name) => setOf(speech, name)?.step.type === "ready");
  const shows = !mine || !speech ? "nothing" : !mine.isRead ? "locked" : isHere && going ? going : "rests";
  useStepRead(shows);
  useEffect(() => {
    const screen = document.querySelector(".over");
    if (screen) screen.scrollTop = 0;
    if (useMyVoice.getState().said?.type !== "measured") return;
    readHeading(".tested h3");
    document.querySelector(".tested")?.scrollIntoView({ block: "center" });
  }, [shows]);
  const body = (): ReactNode => {
    switch (shows) {
      case "nothing":
        return null;
      case "locked":
        return (
          <section className="card fetch">
            <h2>Unlock your iPhone</h2>
            <p className="muted">Desk keeps your voice where it can’t be read while the phone is locked.</p>
          </section>
        );
      case "teach":
        return <Teaching mine={mine!} said={said} />;
      case "test":
        return <Testing mine={mine!} said={said} />;
      case "rests":
        return <Rests mine={mine!} isHere={isHere} />;
    }
  };
  return (
    <main className={shows === "teach" || shows === "test" ? "screen footed" : "screen"}>
      <Bar title="Only my voice" />
      {body()}
    </main>
  );
}

function Rests({ mine, isHere }: { mine: Mine; isHere: boolean }) {
  const isTalking = useSpoken((s) => runningIn(s) !== null);
  const [forgetting, setForgetting] = useState(false);
  const isTaught = mine.taughtAt !== null;
  const inUse = isTalking && <p className="space muted">{IN_USE}</p>;
  const change = useChange(() => undefined);
  return (
    <>
      <p className="space">Desk listens to you, and leaves out music and other people. It does so only where a test showed that it tells your voice from others’ at least 99% of the time. Over loud music, or while somebody talks close to you, it can still miss some of what you say.</p>
      <FetchVoice />
      <FetchVoice name="myVoice" />
      {isHere && !isTaught && (
        <section className="card fetch">
          <div>
            <h2>Teach Desk your voice</h2>
            <p className="muted">You read five short passages aloud, which takes about two minutes. Then you test it where you use it.</p>
          </div>
          <Button kind="main" disabled={isTalking} onPress={startTeaching}>
            Start
          </Button>
          {inUse}
        </section>
      )}
      {isTaught && (
        <>
          <section className="group">
            <h2 className="heading">Whom Desk listens to</h2>
            <Chips label="Whom Desk listens to" of={{ me: "Only me", everyone: "Everyone nearby" }} chosen={mine.isWanted ? "me" : "everyone"} onChoose={(who) => void change.change(wantMyVoice(who === "me"))} />
            {mine.isWanted && <p className="space muted">{passes(mine) ? "Where it hasn’t passed a test, Desk still hears everyone, and says so." : "Until it passes a test, Desk hears everyone, and says so."}</p>}
          </section>
          <section className="group">
            <h2 className="heading">Where the phone is</h2>
            <Chips label="Where the phone is" of={SPOTS} chosen={mine.spot} onChoose={(spot) => void change.change(placePhone(spot))} />
            <p className="space muted">Desk can’t tell, so change it here or as you talk. It doesn’t matter with a headset’s microphone.</p>
            <Problem>{change.problem}</Problem>
          </section>
          <section className="group">
            <h2 className="heading">Tests</h2>
            {mine.setups.length === 0 && <p className="space muted">Nothing is tested yet.</p>}
            {[...mine.setups]
              .sort((a, b) => b.made - a.made)
              .map((tested) => (
                <Tested key={setupWords(tested.setup)} {...tested} />
              ))}
            {isHere && (
              <>
                <p className="space muted">A test takes five to ten minutes of listening and reading, some of it over music. Hold or place the phone, and connect what you talk with, as you will use it.</p>
                <Button kind={mine.setups.some((s) => isAt(s.setup, mine.spot)) ? "plain" : "main"} disabled={isTalking} onPress={startTesting}>
                  Test it {setupWords({ spot: mine.spot, route: "phone" })}
                </Button>
              </>
            )}
            {inUse}
          </section>
          <section className="group">
            <h2 className="heading">Your voice</h2>
            <p className="space">
              You taught it {on(mine.taughtAt!)}. It stays on this phone, and isn’t in its backups.
            </p>
            {isHere && (
              <Button disabled={isTalking} onPress={startTeaching}>
                Teach it again
              </Button>
            )}
            <Button kind="danger" disabled={isTalking} onPress={() => setForgetting(true)}>
              Forget my voice
            </Button>
          </section>
        </>
      )}
      {forgetting && <ForgetSheet onClose={() => setForgetting(false)} />}
    </>
  );
}

const Chips = <T extends string>({ label, of, chosen, onChoose }: { label: string; of: Record<T, string>; chosen: T; onChoose: (chosen: T) => void }) => (
  <div className="chips" role="group" aria-label={label}>
    {(Object.keys(of) as T[]).map((one) => (
      <button key={one} type="button" aria-pressed={chosen === one} onClick={() => onChoose(one)}>
        {of[one]}
      </button>
    ))}
  </div>
);

/** Where the phone is, for the person to change. */
export const Spots = ({ spot, onChoose }: { spot: Spot; onChoose: (spot: Spot) => void }) => <Chips label="Where the phone is" of={SPOTS} chosen={spot} onChoose={onChoose} />;

function Tested({ setup, made, verdict: v }: Mine["setups"][number]) {
  return (
    <section className="card fetch tested" aria-label={titled(setupWords(setup))}>
      <div>
        <div className="need-top">
          <h3>{titled(setupWords(setup))}</h3>
          <span className="tag" data-tone={v.passed ? "done" : "blocked"}>
            {v.passed ? "Passed" : "Didn’t pass"}
          </span>
        </div>
        <p>{verdictWords(v)}</p>
      </div>
      <details className="waited numbers">
        <summary>
          <span>The numbers</span>
          <span className="muted">{titled(on(made))}</span>
          <Icon name="next" size={18} />
        </summary>
        <dl>
          <dt>Missed you</dt>
          <dd>{counted(v.missed)}</dd>
          <dt>Took others for you</dt>
          <dd>{counted(v.accepted)}</dd>
          <dt>Of those, under a second</dt>
          <dd>
            missed you {counted(v.missedShort)}; took others for you {counted(v.acceptedShort)}
          </dd>
          <dt>The others were</dt>
          <dd>
            {v.roomVoices} heard around you, and {v.referenceVoices} that Desk brought
          </dd>
        </dl>
      </details>
    </section>
  );
}

/** How long is left of a recording of `seconds`, counted from when it shows. */
function Countdown({ seconds }: { seconds: number }) {
  const [gone, setGone] = useState(0);
  useEffect(() => {
    const from = Date.now();
    const timer = setInterval(() => setGone(Math.min(seconds, (Date.now() - from) / 1000)), 250);
    return () => clearInterval(timer);
  }, [seconds]);
  return (
    <div className="fetched">
      <progress value={gone} max={seconds} aria-label="Recorded" />
      <p className="muted">{Math.ceil(seconds - gone)} seconds left</p>
    </div>
  );
}

const Reading = ({ read }: { read: string | string[] }) =>
  typeof read === "string" ? (
    <p className="reading">{read}</p>
  ) : (
    <ul className="reading">
      {read.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );

const saidWords = (said: Said): string => {
  switch (said.type) {
    case "kept":
      return `Desk heard ${Math.round(said.seconds)} seconds of your voice.`;
    case "heard":
      return "Desk has that part.";
    case "learned":
      return "Desk knows your voice.";
    case "measured":
      return "Desk is done testing.";
    case "stopped":
      return "Stopped. Record it again when you’re ready.";
    case "notAllowed":
      return `${PAUSES.notAllowed.title}. ${PAUSES.notAllowed.text}`;
    case "refused":
      return said.why;
  }
};

/** What is recorded now or next, and the buttons for it. `record` is none once
 *  all of it is recorded, and `finish` makes something of it. */
function Recorder({ mine, said, record, finish, children }: { mine: Mine; said: Said | null; record: { label: string; does: () => void } | null; finish: { label: string; does: () => void }; children: ReactNode }) {
  const { doing } = mine;
  const isBusy = doing.type !== "nothing";
  const isRefused = said?.type === "refused" || said?.type === "notAllowed";
  return (
    <>
      <section className="card fetch">{children}</section>
      <Foot>
        {doing.type === "recording" && <Countdown seconds={doing.seconds} />}
        <p className={isRefused ? "problem" : "muted"} role="status">
          {doing.type === "opening" && "Turning the microphone on…"}
          {doing.type === "working" && "Desk works through what it heard…"}
          {!isBusy && said && saidWords(said)}
        </p>
        {!isBusy && said?.type === "notAllowed" && <Button onPress={() => void openSettings()}>Open Settings</Button>}
        <Button disabled={doing.type === "working"} onPress={callOffVoice}>
          Cancel
        </Button>
        {isBusy ? (
          <Button kind="main" disabled={doing.type === "working"} onPress={stopRecording}>
            Stop
          </Button>
        ) : (
          <Button kind="main" onPress={(record ?? finish).does}>
            {(record ?? finish).label}
          </Button>
        )}
      </Foot>
    </>
  );
}

function Teaching({ mine, said }: { mine: Mine; said: Said | null }) {
  const step = stepAfter(mine.steps);
  useStepRead(step ?? "all", ".fetch h2");
  return (
    <Recorder
      mine={mine}
      said={said}
      record={step && { label: "Record this", does: () => void teach(step) }}
      finish={{ label: "Learn my voice", does: () => void finishTeaching() }}
    >
      {step ? (
        <>
          <div>
            <p className="muted">
              Passage {mine.steps.length + 1} of {TEACHES.length}
            </p>
            <h2>{TEACH_WORDS[step].title}</h2>
            <p className="muted">{TEACH_WORDS[step].where} It records for 25 seconds.</p>
          </div>
          <Reading read={PASSAGES[step]} />
        </>
      ) : (
        <h2>You read all of it</h2>
      )}
    </Recorder>
  );
}

function Testing({ mine, said }: { mine: Mine; said: Said | null }) {
  const readLast = useMyVoice((s) => s.readLast);
  const { spot } = mine;
  const part = partAfter(mine.test, readLast);
  const heard = mine.test?.heard;
  const isRead = part === "read" || part === "read-over-music";
  const words = part && partWords(part, spot);
  useStepRead(part ? `${part}${heard?.trials ?? 0}` : "all", ".fetch h2");
  return (
    <Recorder
      mine={mine}
      said={said}
      record={part && { label: isRead ? "Record a round" : "Record it", does: () => void test(part) }}
      finish={{ label: "See the result", does: () => void finishTesting() }}
    >
      <div>
        <p className="muted">{titled(setupWords(mine.test?.setup ?? { spot, route: "phone" }))}</p>
        <h2>{words?.title ?? "Desk heard you often enough"}</h2>
        {words && <p className="muted">{words.text}</p>}
      </div>
      {spot === "car" && <p>Do this parked, never while you drive.</p>}
      {isRead && <Reading read={ROOM_COMMANDS} />}
      {!!heard?.trials && (
        <div className="fetched">
          <progress value={Math.min(heard.trials, heard.needed)} max={heard.needed} aria-label="Heard" />
          <p className="muted">
            Heard you {heard.trials} times. It takes {heard.needed} to be sure.
          </p>
        </div>
      )}
    </Recorder>
  );
}

function ForgetSheet({ onClose }: { onClose: () => void }) {
  const { busy, problem, change } = useChange(onClose, NOT_FORGOTTEN);
  const set = useSpeech((s) => setOf(s.speech, "myVoice"));
  const forget = async (withModels: boolean): Promise<void> => {
    await forgetVoice();
    if (withModels && !(await removeModels("myVoice"))) throw new Error("a conversation uses the speech models");
  };
  return (
    <Sheet title="Forget your voice?" onClose={onClose}>
      <p>Your voice and its tests are deleted from this phone. Desk then hears everyone nearby.</p>
      <Problem>{problem}</Problem>
      <Button kind="danger" busy={busy} onPress={() => void change(forget(false))}>
        Forget it
      </Button>
      {!!set?.here && (
        <Button kind="danger" busy={busy} onPress={() => void change(forget(true))}>
          Forget it, and free {sizeWords(set.here)}
        </Button>
      )}
      <Button disabled={busy} onPress={onClose}>
        Keep it
      </Button>
    </Sheet>
  );
}
