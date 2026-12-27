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
import { chooseMode, forgetVoice, openSettings, placePhone, removeModels, wantMyVoice, type MyVoice as Mine, type Spot } from "../native";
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
  const isBusy = isTalking || mine.doing.type !== "nothing";
  const change = useChange(() => undefined);
  return (
    <>
      <p className="space">Desk listens to you, and leaves out music and other people. It does so only where a test showed that it tells your voice from others’ at least 99% of the time. Even there it can mishear you, take in a few words from somebody close by, or miss something you say without telling you, most of all over loud music.</p>
      <FetchVoice />
      <FetchVoice name="myVoice" />
      {isHere && !isTaught && (
        <section className="card fetch">
          <div>
            <h2>Teach Desk your voice</h2>
            {mine.isLost && <p>Desk can’t read what it knew of your voice any more, so it has to hear you again.</p>}
            <p className="muted">You read five short passages aloud, which takes about two minutes. Then you test it where you use it.</p>
          </div>
          <Button kind="main" disabled={isBusy} onPress={startTeaching}>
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
          <Isolation mine={mine} isTalking={isTalking} />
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
                <p className="space muted">A test takes five to ten minutes of listening and reading, some of it over music. With music on, most places don’t pass. Hold or place the phone, and connect what you talk with, as you will use it.</p>
                <Button kind={mine.setups.some((s) => isAt(s.setup, mine.spot)) ? "plain" : "main"} disabled={isBusy} onPress={startTesting}>
                  Test it {setupWords({ spot: mine.spot, route: "phone" })}
                </Button>
              </>
            )}
            {inUse}
          </section>
          <section className="group">
            <h2 className="heading">Your voice</h2>
            <p className="space">
              You taught it {on(mine.taughtAt!)}. It stays on this phone, and isn’t in its backups. Removing a computer or a workspace from Desk doesn’t remove it: only Forget my voice does.
            </p>
            {isHere && (
              <Button disabled={isBusy} onPress={startTeaching}>
                Teach it again
              </Button>
            )}
            <Button kind="danger" disabled={isBusy} onPress={() => setForgetting(true)}>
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

/** The microphone mode iOS has for Desk, which only the person can choose. */
function Isolation({ mine: { mode, doing }, isTalking }: { mine: Mine; isTalking: boolean }) {
  const { problem, change } = useChange(() => undefined);
  const isChoosing = doing.type === "choosing";
  const isOn = mode === "voiceIsolation";
  return (
    <section className="group">
      <h2 className="heading">Voice Isolation</h2>
      <p className="space muted" role="status">
        {isChoosing
          ? "Choose Voice Isolation in what your iPhone shows."
          : `Your iPhone can take out noise before Desk hears it, when you talk with nothing connected. ${isOn ? "It was on when Desk last listened." : "Turn it on before you test."} A test counts only with this as it was.`}
      </p>
      <Problem>{problem}</Problem>
      {isChoosing ? (
        <Button kind="main" onPress={stopRecording}>
          Done
        </Button>
      ) : (
        <Button disabled={isTalking || doing.type !== "nothing"} onPress={() => void change(chooseMode())}>
          {isOn ? "Change it" : "Turn on Voice Isolation"}
        </Button>
      )}
    </section>
  );
}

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
          {v.lost && (
            <>
              <dt>Lost of what you read</dt>
              <dd>{counted(v.lost)}</dd>
            </>
          )}
          {v.wrong && (
            <>
              <dt>Words wrong, left out or put in</dt>
              <dd>{counted(v.wrong)}</dd>
            </>
          )}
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

/** `next` is what there is to press again, once all of it is recorded. */
const saidWords = (said: Said, next: string | null): string => {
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
      return next ? `Stopped. What you recorded is kept: press ${next} when you’re ready.` : "Stopped. Record it again when you’re ready.";
    case "notAllowed":
      return `${PAUSES.notAllowed.title}. ${PAUSES.notAllowed.text}`;
    case "refused":
      return said.why;
  }
};

const WORKS = "Desk works through what it heard…";

/** What is recorded now or next, and the buttons for it. `record` is none once
 *  all of it is recorded, and `finish` makes something of it. */
function Recorder({ mine, said, record, finish, children }: { mine: Mine; said: Said | null; record: { label: string; does: () => void } | null; finish: { label: string; works: string; does: () => void }; children: ReactNode }) {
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
          {doing.type === "working" && (record ? WORKS : finish.works)}
          {!isBusy && said && saidWords(said, record ? null : finish.label)}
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
      finish={{ label: "Learn my voice", works: WORKS, does: () => void finishTeaching() }}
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
  const { spot } = mine;
  const part = partAfter(mine.test);
  const heard = mine.test?.heard;
  const isRead = part === "read" || part === "read-over-music";
  const words = part && partWords(part, spot);
  useStepRead(part ? `${part}${heard?.trials ?? 0}` : "all", ".fetch h2");
  return (
    <Recorder
      mine={mine}
      said={said}
      record={part && { label: isRead ? "Record a round" : "Record it", does: () => void test(part) }}
      finish={{ label: "See the result", works: "Desk works through all it heard, which can take a few minutes…", does: () => void finishTesting() }}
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
          <progress value={heard.trials} max={heard.trials + heard.more} aria-label="Heard" />
          <p className="muted">
            Heard you {heard.trials} times. {heard.more ? `It takes at least ${heard.more} more to be sure.` : "That’s often enough to be sure."}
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
