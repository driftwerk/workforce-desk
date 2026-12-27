import { useState } from "react";
import { resumeChannel, resumeHelper, stopChannel, stopHelper, type Resumed, type WorkChannel } from "../chat/channels";
import { useChat } from "../chat/store";
import { agentKey, FEATURES, type Agent, type HubAccount } from "../chat/types";
import { liftsPause } from "../rooms/bossState";
import { plainError } from "../ui/plainError";
import { titleOf } from "../rooms/workList";
import { workChannelOn } from "./channels";
import { clip, NAME_MAX } from "./list";
import type { HelperChip } from "./helpers";
import { threadsMoved } from "./store";

// Stop and Resume on the open thread's header, for the helper at work on
// it, or the old work channel it is on a hub that still runs channels.

/** What a Resume that lifted nothing says, where its hub doesn't say why. */
export const STAYS_PAUSED = "It stays paused while everything is stopped or work channels are off.";

/** How a boss's child is stopped and resumed, and what a Resume that left
 *  it paused says. */
interface Pausing {
  stop: (hub: HubAccount, agent: string, conversation: string) => Promise<void>;
  resume: (hub: HubAccount, agent: string, conversation: string) => Promise<Resumed>;
  stays: (r: Resumed) => string | null;
}

const HELPER: Pausing = { stop: stopHelper, resume: resumeHelper, stays: (r) => r.said };
const CHANNEL: Pausing = { stop: stopChannel, resume: resumeChannel, stays: (r) => (r.lifted ? null : (r.said ?? STAYS_PAUSED)) };

/** Stop while `stops`, else Resume while `resumes`, for `child` of boss
 *  `agent`; why it stays paused, or what went wrong, said beneath. */
function StopResume({ agent, hub, child, stops, resumes, pausing }: { agent: Agent; hub: HubAccount; child: WorkChannel; stops: boolean; resumes: boolean; pausing: Pausing }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!stops && !resumes) return null;
  const base = agentKey(agent);
  const act = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const said = stops ? (await pausing.stop(hub, agent.id, child.conversation), null) : pausing.stays(await pausing.resume(hub, agent.id, child.conversation));
      await useChat.getState().loadChannels(base);
      const now = useChat.getState().channels[base]?.find((c) => c.conversation === child.conversation);
      if (said && now?.paused) setProblem(said);
    } catch (e) {
      setProblem(plainError(e));
    }
    setBusy(false);
    threadsMoved(agent.hubId, agent.id);
  };
  return (
    <>
      <button type="button" className="btn btn-sm threads-pane-stop" disabled={busy} onClick={() => void act()}>
        {stops ? "Stop" : "Resume"}
      </button>
      {problem && (
        <p className="threads-pane-said small" role="status">
          {problem}
        </p>
      )}
    </>
  );
}

/** Stop for the open thread's helper at work, Resume for one paused that
 *  your Resume lifts, as `chip` says it stands. */
export const HelperStop = ({ agent, hub, helper, chip }: { agent: Agent; hub: HubAccount; helper: WorkChannel; chip: HelperChip }) => (
  <StopResume agent={agent} hub={hub} child={helper} stops={chip.working} resumes={helper.state === "open" && liftsPause(helper.paused, helper.resumable)} pausing={HELPER} />
);

/** The old work channel the thread on row `anchor` of DM `key` is, on a
 *  hub that still lists it. */
export const useChannelOn = (key: string, anchor: string): WorkChannel | undefined => useChat((s) => workChannelOn(s.channels[key] ?? [], anchor));

/** Stop for old work channel `c` at work, Resume for one paused that your
 *  Resume lifts on a hub that resumes channels. */
export function ChannelStop({ agent, hub, c }: { agent: Agent; hub: HubAccount; c: WorkChannel }) {
  const resumes = useChat((s) => !!s.conversations[agentKey(agent)]?.features?.has(FEATURES.channelResume));
  const open = c.state === "open";
  return (
    <StopResume
      agent={agent}
      hub={hub}
      child={c}
      stops={open && !c.paused && (c.running || c.queued)}
      resumes={open && resumes && liftsPause(c.paused, c.resumable)}
      pausing={CHANNEL}
    />
  );
}

/** Old work channel `c`'s name in its thread's reply box. */
export const channelName = (c: WorkChannel): string => clip(titleOf(c), NAME_MAX);

/** What writing in old work channel `c` does besides: reopens it once done,
 *  and lifts your Stop. */
export const writingIn = (c: WorkChannel): string | undefined =>
  c.state !== "open" ? "Writing here reopens the channel" : c.paused === "stop" ? "Writing here resumes the channel" : undefined;
