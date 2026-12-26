import type { ReactNode } from "react";
import { useApprovals } from "./approvals";
import { Icon } from "./icons";
import { keyOf, partsOf } from "./keys";
import type { TalkEnd, TalkView } from "./native";
import { showTalk, useNav } from "./nav";
import { isWorkspace, nameOf, placeOf } from "./places";
import { runningIn, useSpoken } from "./spoken";
import { dropAttempt, end, seen, standOf, useAgentName, useTalking, waitsForThem, type Step } from "./talking";
import { DIDNT_END, endWords, microphoneWords, refusalWords, standWords } from "./talkWords";
import { IconButton } from "./ui";

/** Whom the person talks with, and whether the microphone is on, over every
 *  other screen; and that it ended or never began, until they have seen
 *  that. */
export function TalkBar() {
  const key = useSpoken(runningIn);
  const view = useSpoken((s) => s.view);
  const { attempt, isUntold } = useTalking();
  // They came from its screen, and go back there.
  const isUnder = useNav((s) => s.over.some((p) => p.page === "talk"));
  if (key) return <Going at={key} view={view} />;
  if (attempt && attempt.step.type !== "begins") return isUnder ? null : <NotBegun at={attempt.key} step={attempt.step} />;
  return isUntold && view?.phase === "ended" ? <Over view={view} /> : null;
}

const Strip = ({ at, isOn = false, title, line, isNews = false, children }: { at: string; isOn?: boolean; title: string; line: string; isNews?: boolean; children: ReactNode }) => (
  <aside className="talk-bar" aria-label="Your conversation">
    <button type="button" className="talk-back" onClick={() => showTalk(at)}>
      <Icon name={isOn ? "voice" : "muted"} />
      <span className="row-words" role={isNews ? "status" : undefined}>
        <b>{title}</b>
        <span className="muted">{line}</span>
      </span>
    </button>
    {children}
  </aside>
);

function Going({ at, view }: { at: string; view: TalkView | null }) {
  const name = useAgentName(at);
  const ending = useTalking((s) => s.ending);
  const { isAnswered } = useApprovals(view);
  const stand = ending === "asked" ? "ending" : standOf(view, isAnswered);
  const isTold = stand === "paused" || stand === "starting" || stand === "ending";
  const line = stand !== "ending" && waitsForThem(view, isAnswered) ? "Needs you" : isTold ? standWords(stand, view, name) : null;
  const isOn = !view || view.microphone === "on";
  const isStuck = ending === "late" && stand !== "ending";
  return (
    <Strip at={at} isOn={isOn} title={`Talking with ${name}`} line={[isStuck && DIDNT_END, microphoneWords(view, true), line].filter(Boolean).join(" · ")} isNews={isStuck}>
      <button type="button" className="talk-end" disabled={stand === "ending"} onClick={end}>
        End
      </button>
    </Strip>
  );
}

const placeNameOf = (at: string): string => {
  const place = placeOf(partsOf(at).place);
  return place ? nameOf(place) : "its computer";
};

function NotBegun({ at, step }: { at: string; step: Exclude<Step, { type: "begins" }> }) {
  const name = useAgentName(at);
  const place = placeOf(partsOf(at).place);
  const why = step.type === "refused" ? refusalWords(step.why, name, placeNameOf(at), !!place && isWorkspace(place)).title : step.type === "fetch" ? "Desk needs to fetch its voice first" : "Tap to go on";
  return (
    <Strip at={at} title={`Your talk with ${name} didn’t begin`} line={why} isNews>
      <IconButton icon="close" label="Dismiss" onPress={dropAttempt} />
    </Strip>
  );
}

function Over({ view }: { view: TalkView }) {
  const at = keyOf(view.place, view.agent);
  const name = useAgentName(at);
  return (
    <Strip at={at} title={`Your talk with ${name} ended`} line={endWords(view.why as TalkEnd, name, placeNameOf(at)).title} isNews>
      <IconButton icon="close" label="Dismiss" onPress={seen} />
    </Strip>
  );
}
