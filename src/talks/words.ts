import { agoText, dayText } from "../board/ticketRich";
import { syncHubId } from "../hub/boardSync";
import type { SyncHub } from "../hub/types";
import type { Agent, HubAccount } from "../chat/types";
import type { GrantView, Speaker, Talk, TalkMessage, TalkState } from "./api";

/** Who a talk is between, and where the other agent is, as you read them. */
export interface Names {
  agent: string;
  peer: string;
  hub: string;
}

/** The paired hub a talk's linked hub `syncId` is, if this computer is
 *  paired to it. */
export const pairedFor = (syncId: string, paired: readonly HubAccount[]): HubAccount | undefined =>
  paired.find((h) => !h.local && syncHubId(h.id) === syncId);

/** `talk`'s names, its agent being on hub `hubId`: each agent's own name
 *  where Desk knows it, the linked hub's name as kept, else as paired. */
export const namesOf = (talk: Pick<Talk, "agent" | "peer" | "hub">, hubId: string, roster: readonly Agent[], paired: readonly HubAccount[], kept: readonly SyncHub[] | null): Names => {
  const there = pairedFor(talk.hub, paired);
  const named = (hub: string | undefined, id: string) => roster.find((a) => a.hubId === hub && a.id === id)?.name ?? id;
  return {
    agent: named(hubId, talk.agent),
    peer: named(there?.id, talk.peer),
    hub: kept?.find((k) => k.id === talk.hub)?.name ?? there?.label ?? talk.hub,
  };
};

export type Tone = "working" | "blocked" | "done" | "idle" | "signal" | "failed";

/** Each state's chip. */
export const STATE_CHIP: Record<TalkState, { label: string; tone: Tone }> = {
  asking: { label: "Needs your OK", tone: "signal" },
  open: { label: "Working", tone: "working" },
  stopped: { label: "Stopped", tone: "blocked" },
  ended: { label: "Finished", tone: "done" },
  failed: { label: "Didn’t finish", tone: "failed" },
  declined: { label: "Not allowed", tone: "idle" },
  lapsed: { label: "Not answered", tone: "idle" },
};

/** What an agent never shares in a talk, whatever is allowed. */
export const WONT_SHARE = ["Your other chats, files or memory", "Keys, passwords or sign-ins", "Anything from your other workspaces"] as const;

/** Whether `talk` can change any more: a stopped one can carry on. */
export const settled = (state: TalkState): boolean => state === "declined" || state === "lapsed" || state === "ended" || state === "failed";

/** Whether you may let `talk` carry on: you stopped it yourself. */
export const resumable = (talk: Pick<Talk, "state" | "why">): boolean => talk.state === "stopped" && talk.why === "person";

/** Why a stopped talk stopped, in words. */
const stopped = (why: string | null): string =>
  why === "person" ? "Stopped by you" : why === "time" ? "Stopped: its time ran out" : why === "revoked" ? "Stopped: you revoked this pair" : "Stopped";

/** What `talk` is doing now, its last message `last`, in one line. */
export const activity = (talk: Pick<Talk, "state" | "why">, last: TalkMessage | null, n: Names): string => {
  switch (talk.state) {
    case "asking":
      return "Waiting for your OK";
    case "open":
      if (!last) return "Starting";
      if (last.speaker === "hub") return last.text;
      if (last.passing === "queued") return `Sending to ${n.peer}`;
      return last.speaker === "peer" ? `${n.agent} is reading ${n.peer}’s reply` : `${n.peer} is working`;
    case "stopped":
      return stopped(talk.why);
    case "ended":
      return "Finished";
    case "failed":
      return talk.why ? `Didn’t finish: ${talk.why}` : "Didn’t finish";
    case "declined":
      return "You said no";
    case "lapsed":
      return "Not answered within a day";
  }
};

/** The one line a request folds to once it is answered. */
export const answered = (talk: Pick<Talk, "state" | "scope" | "until">, n: Names): string => {
  if (talk.state === "declined") return `Not allowed. ${n.agent} won’t contact ${n.peer}.`;
  if (talk.state === "lapsed") return `Not answered within a day, so ${n.agent} didn’t contact ${n.peer}.`;
  const pair = `${n.agent} and ${n.peer} on ${n.hub}`;
  switch (talk.scope) {
    case "once":
      return `Allowed once: ${pair}, this conversation only.`;
    case "always":
      return `${n.agent} may talk to ${n.peer} on ${n.hub} from now on.`;
    case "until":
      return `${n.agent} may talk to ${n.peer} on ${n.hub} until ${talk.until ? dayText(talk.until) : "the date you chose"}.`;
    default:
      return `${n.agent} is talking to ${n.peer} on ${n.hub}.`;
  }
};

/** Why the other hub wouldn't take a talk you allowed: this hub's name for
 *  the reason, and its words. */
export interface NotTaken {
  reason: string;
  said: string;
}

/** Why the other hub takes no talk with this agent, by its hub's reason:
 *  one Desk doesn't know, in the hub's own words. */
export const notOffered = ({ reason, said }: NotTaken, n: Names): string => {
  switch (reason) {
    case "no_agent":
      return `${n.hub} has no agent called ${n.peer} that you can reach.`;
    case "needs_updating":
      return `${n.hub} needs updating before its agents can take conversations from other workspaces.`;
    case "switched_off":
      return `${n.hub} has conversations from other workspaces switched off. An administrator there can switch them on.`;
    case "not_for_person":
      return `${n.hub} doesn’t let your agents talk to ${n.peer}, or asks first each time. An administrator there can change that.`;
    case "takes_no_talks":
      return `${n.peer} on ${n.hub} doesn’t take conversations from other workspaces.`;
    case "key_refused":
      return `${n.hub} doesn’t take the key Desk has for it. Whoever runs it can say why, or disconnect it in Settings › Workspaces and add it again.`;
    case "hub_refused":
      return `${n.hub} turned you away. Whoever runs it can say why.`;
    case "busy":
      return `${n.hub} is being asked too often. Try again in a few minutes.`;
    case "unusable":
      return `${n.hub} answered in a way Desk can’t use. Whoever runs it can look into it.`;
    case "unreachable":
      return `${n.hub} can’t be reached right now. Try again in a few minutes.`;
    default:
      return said;
  }
};

/** Who said a message, as the talk shows it. */
export const speakerName = (speaker: Speaker, n: Names): string =>
  speaker === "agent" ? n.agent : speaker === "peer" ? n.peer : speaker === "person" ? "You" : n.hub;

/** What a message's place says beside its speaker: a reply is marked as
 *  written outside, on the other hub. */
export const passingNote = (m: Pick<TalkMessage, "speaker" | "passing">, n: Names): string | null =>
  m.passing === "queued"
    ? "sending…"
    : m.passing === "dropped"
      ? "not sent"
      : m.speaker === "person"
        ? `you stepped in · ${n.agent} and ${n.peer} see this`
        : m.speaker === "peer"
          ? `outside text · written on ${n.hub}`
          : null;

/** A pair's OK, as Settings lists it: how long it holds, and since when or
 *  what then. */
export const scopeWords = (g: Pick<GrantView, "scope" | "until" | "createdAt" | "active" | "lastTalkedAt">): { scope: string; sub: string } => {
  switch (g.scope) {
    case "always":
      return { scope: "Always", sub: `since ${dayText(g.createdAt)}` };
    case "until":
      return g.active && g.until ? { scope: `Until ${dayText(g.until)}`, sub: "then asks again" } : { scope: "Ended", sub: g.until ? `on ${dayText(g.until)}` : "asks again" };
    case "once":
      return { scope: "Once", sub: `used on ${dayText(g.lastTalkedAt ?? g.createdAt)}` };
  }
};

/** When a pair last talked, in words. */
export const lastTalked = (at: string | null, now = Date.now()): string => {
  if (!at) return "Not yet";
  const hours = (now - new Date(at).getTime()) / 3_600_000;
  return hours < 24 ? agoText(at, now) : hours < 48 ? "Yesterday" : dayText(at);
};
