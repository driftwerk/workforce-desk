import { Component, type ReactNode } from "react";
import { runningIn, useSpoken } from "./spoken";
import { end, useTalking } from "./talking";
import { DIDNT_END, microphoneWords } from "./talkWords";
import { Button } from "./ui";

/** A conversation goes on whatever became of the page. */
function StillTalking() {
  const isRunning = useSpoken((s) => runningIn(s) !== null);
  const view = useSpoken((s) => s.view);
  const ending = useTalking((s) => s.ending);
  if (!isRunning) return null;
  return (
    <>
      <p role="status">{ending === "late" ? DIDNT_END : `${ending ? "Ending…" : "You’re still talking with an agent."} ${microphoneWords(view, true)}.`}</p>
      <Button busy={ending === "asked"} onPress={end}>End the conversation</Button>
    </>
  );
}

/** Around the app: a screen that failed says so, and can be opened again. */
export class Failed extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="screen plain">
        <div className="bottom" />
        <h1>Something went wrong here</h1>
        <p className="muted lead">Nothing on your computer changed. Messages still to be sent are kept.</p>
        <Button kind="main" onPress={() => location.reload()}>
          Open Desk again
        </Button>
        <StillTalking />
      </main>
    );
  }
}
