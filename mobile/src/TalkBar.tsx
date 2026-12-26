import { Icon } from "./icons";
import { partsOf } from "./keys";
import type { TalkEnd, TalkView } from "./native";
import { showTalk } from "./nav";
import { nameOf, placeOf } from "./places";
import { runningIn, useSpoken } from "./spoken";
import { end, isUntold, seen, standOf, useAgentName, useTalking } from "./talking";
import { endWords, microphoneWords, standWords } from "./talkWords";
import { IconButton } from "./ui";

/** Whom the person talks with, and whether the microphone is on, over every
 *  other screen; and that it ended, until they have seen that. */
export function TalkBar() {
  const key = useSpoken(runningIn);
  const view = useSpoken((s) => s.view);
  const told = useTalking((s) => s.told);
  if (key) return <Going at={key} view={view} />;
  return isUntold(view, told) ? <Over view={view!} /> : null;
}

function Going({ at, view }: { at: string; view: TalkView | null }) {
  const name = useAgentName(at);
  const stand = standOf(view);
  const isTold = stand === "paused" || stand === "starting" || stand === "ending";
  const line = view?.asks.length ? "Needs you" : isTold ? standWords(stand, view, name) : null;
  return (
    <aside className="talk-bar" aria-label="Your conversation">
      <button type="button" className="talk-back" data-microphone={view?.microphone ?? "off"} onClick={() => showTalk(at)}>
        <Icon name={view?.microphone === "on" ? "voice" : "muted"} />
        <span className="row-words">
          <b>Talking with {name}</b>
          <span className="muted">{[line, microphoneWords(view)].filter(Boolean).join(" · ")}</span>
        </span>
      </button>
      <button type="button" className="talk-end" disabled={stand === "ending"} onClick={end}>
        End
      </button>
    </aside>
  );
}

function Over({ view }: { view: TalkView }) {
  const at = `${view.place}/${view.agent}`;
  const name = useAgentName(at);
  const place = placeOf(partsOf(at).place);
  return (
    <aside className="talk-bar" aria-label="Your conversation">
      <button type="button" className="talk-back" data-microphone="off" onClick={() => showTalk(at)}>
        <Icon name="muted" />
        <span className="row-words" role="status">
          <b>Your talk with {name} ended</b>
          <span className="muted">{endWords(view.why as TalkEnd, name, place ? nameOf(place) : "its computer").title}</span>
        </span>
      </button>
      <IconButton icon="close" label="Dismiss" onPress={seen} />
    </aside>
  );
}
