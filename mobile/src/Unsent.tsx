import { formAnswerParts } from "../../src/chat/forms";
import { agentOn } from "./agents";
import { canLetGo, sendAgain, takeBack, useChats } from "./chat";
import { Files } from "./Files";
import { keyOf } from "./keys";
import { useLive } from "./live";
import { isBehind, isTheirs, type Outbox, type Outgoing } from "./outbox";
import { isReached, nameOf, type Place } from "./places";

/** What the person wrote, as they read it: of a form they filled in, its
 *  summary without the values under it. */
export const asRead = (text: string): string => formAnswerParts(text)?.summary ?? text;

const STANDS: Record<Outgoing["state"], string> = {
  waiting: "Waiting to send",
  sending: "Sending…",
  held: "On its way: it’s still busy",
  kept: "Sent",
  refused: "Not sent",
  unsure: "May already have been sent",
  stopped: "Stopped",
};

/** One that a workspace wouldn't take yet, so this phone has it still. */
const NOT_YET = "Waiting to send: it’s still busy";

/** What the person wrote that the conversation doesn't show yet; `named`,
 *  with who each is for; `quiet`, where VoiceOver isn’t to speak of it by
 *  itself. */
export const Unsent = ({ place, box, named = false, quiet = false }: { place: Place; box: Outbox; named?: boolean; quiet?: boolean }) => (
  <>
    {box.map((m) => (
      <Waiting key={m.id} place={place} message={m} named={named} quiet={quiet} behind={isBehind(box, m)} />
    ))}
    {!isReached(place) && box.some((m) => m.state === "waiting" && !isBehind(box, m)) && (
      <p className="muted note">What waits here goes when {nameOf(place)} is back.</p>
    )}
  </>
);

function Waiting({ place, message: m, named, quiet, behind }: { place: Place; message: Outgoing; named: boolean; quiet: boolean; behind: boolean }) {
  const key = keyOf(place.id, m.agent);
  const was = useChats((s) => s.chats[key]?.name ?? null);
  const desk = useLive((s) => s.desks[place.id]);
  const to = agentOn(desk, m.agent, was);
  // The conversation shows what it's sent for again.
  const isAgain = !!m.again && (m.state === "waiting" || m.state === "held");
  return (
    <div className="outgoing">
      {!isAgain && m.files && <Files at={key} files={m.files} online={isReached(place)} />}
      {!isAgain && m.text !== "" && <p className="bubble">{asRead(m.text)}</p>}
      <p className={isTheirs(m) ? "problem" : "muted"} role={quiet ? undefined : "status"}>
        {named && `To ${to.name ?? (to.reach === "gone" ? "an agent that’s gone" : "an agent")} · `}
        {behind ? "Waiting for the one above" : isAgain ? `Seeing whether ${to.name ?? "the agent"} is still working on it…` : m.state === "held" && !m.tried ? NOT_YET : STANDS[m.state]}
        {m.why && !behind && `: ${m.why}`}
      </p>
      {(isTheirs(m) || m.state === "stopped") && (
        <button type="button" className="link" onClick={() => void sendAgain(key, m.id)}>
          {m.state === "refused" ? "Try again" : "Send again"}
        </button>
      )}
      {canLetGo(key, m) && (
        <button type="button" className="link" onClick={() => void takeBack(key, m.id)}>
          {m.state === "unsure" || m.state === "stopped" ? "Leave it" : "Don’t send"}
        </button>
      )}
    </div>
  );
}
