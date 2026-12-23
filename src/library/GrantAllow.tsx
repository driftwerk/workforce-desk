import { useState } from "react";
import { GrantButtons, GrantLines } from "../chat/grant";
import { useChat } from "../chat/store";
import type { PermissionChoice } from "../chat/types";
import { decideApproval } from "../hubs/surface";
import { plainError } from "../ui/plainError";
import "../styles/library.css";
import { libraryOf, type GrantAsk } from "./api";
import { readWatched } from "./feeds";

/** Where a feed's helper's ask stands: not raised, being raised or
 *  answered, shown to be answered, or settled with what came of it. */
type Stage = { at: "idle" } | { at: "busy"; ask: GrantAsk | null } | { at: "asked"; ask: GrantAsk } | { at: "done"; said: string };

/** What answering a helper's ask did, in words. */
const SAID: Record<PermissionChoice, string> = {
  allow_once: "Allowed. Its data is on its way.",
  allow_always: "Allowed for everyone. Its data is on its way.",
  deny_once: "Left as it is: it won’t fetch until it’s allowed.",
  deny_always: "Left as it is.",
  allow_session: "Allowed.",
  allow_in_folder: "Allowed.",
};

/** The Allow of a feed (`feedId` on `hubId`) waiting for its helper
 *  `skill` to be let use its tools: it raises the helper's ask, the same
 *  one its card in a conversation and your Needs you list show, and answers
 *  it here. */
export function GrantAllow({ hubId, feedId, skill }: { hubId: string; feedId: string; skill: string }) {
  const hub = useChat((s) => s.hubs.find((h) => h.id === hubId));
  const [stage, setStage] = useState<Stage>({ at: "idle" });
  const [problem, setProblem] = useState<string | null>(null);
  if (!hub) return null;
  const done = (said: string) => {
    setStage({ at: "done", said });
    void readWatched(hubId);
  };
  const ask = async () => {
    setStage({ at: "busy", ask: null });
    setProblem(null);
    try {
      const asked = await libraryOf(hub).allow(feedId);
      if (asked) setStage({ at: "asked", ask: asked });
      else done(`${skill} may already use its tools. Its data is on its way.`);
    } catch (e) {
      setStage({ at: "idle" });
      setProblem(plainError(e));
    }
  };
  const answer = async (asked: GrantAsk, choice: PermissionChoice) => {
    setStage({ at: "busy", ask: asked });
    setProblem(null);
    try {
      const decided = await decideApproval(hub, asked.request_id, choice);
      done(decided === "already_resolved" ? "It was already answered." : SAID[choice]);
    } catch (e) {
      setStage({ at: "asked", ask: asked });
      setProblem(plainError(e));
    }
  };
  const shown = stage.at === "asked" || stage.at === "busy" ? stage.ask : null;
  return (
    <div className="lib-grant" role="group" aria-label={`Allow ${skill}`}>
      {stage.at === "done" ? (
        <p className="small muted lib-feed-line" role="status">
          {stage.said}
        </p>
      ) : shown ? (
        <div className="dm-action approval-card">
          <p className="msg-text">{shown.question}</p>
          <GrantLines lines={shown.lines} />
          <GrantButtons everyone={shown.everyone} busy={stage.at === "busy"} onAnswer={(choice) => void answer(shown, choice)} />
        </div>
      ) : (
        <button type="button" className="btn btn-approve" aria-disabled={stage.at === "busy"} onClick={() => void ask()}>
          Allow {skill}…
        </button>
      )}
      {problem && (
        <span className="small state-blocked" role="alert">
          {problem}
        </span>
      )}
    </div>
  );
}
