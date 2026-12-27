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

/** What an agent is told never to share in a talk beyond what its request
 *  names. Its hub takes out the keys it recognises; the rest is its word. */
export const TOLD_NOT_TO_SHARE = ["Your other chats, files or memory", "Keys, passwords or sign-ins", "Anything from your other workspaces"] as const;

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

/** Why a talk you allowed couldn't be: the hub's name for the reason, or
 *  Desk's own (`KEY_*`), and the hub's words. */
export interface NotTaken {
  reason: string;
  said: string;
}

/** The other hub lets no Desk make its own key. */
export const KEY_NOT_ALLOWED = "key_not_allowed";
/** The other hub couldn't make Desk a key, for some other reason. */
export const KEY_NOT_MADE = "key_not_made";
/** The other hub has no way to make Desk a key. */
export const KEY_BY_HAND = "key_by_hand";
/** Whether a hub that answers a request for a key with `status` has no way
 *  to make one: asking again can't work. */
export const makesNoKey = (status: number): boolean => status === 404 || status === 405;
/** It refused the key Desk had just made there, too. */
export const KEY_REFUSED_AGAIN = "key_refused_again";
/** Its key is kept on a hub other than this computer's. */
export const KEY_ELSEWHERE = "key_elsewhere";
/** The other hub isn't linked on the hub that keeps the talk, which only
 *  that hub can link. */
export const NOT_LINKED_THERE = "not_linked_there";
/** The link its key is for is to another address than the hub Desk is
 *  paired to under that name. */
export const KEY_OTHER_ADDRESS = "key_other_address";

/** The reasons a key you make there and paste into Desk may mend. */
const MENDED_BY_A_KEY: ReadonlySet<string> = new Set([KEY_NOT_ALLOWED, KEY_NOT_MADE, KEY_BY_HAND, KEY_REFUSED_AGAIN]);
export const wantsKey = (why: NotTaken | null): boolean => !!why && MENDED_BY_A_KEY.has(why.reason);

/** The reasons that pass by themselves, so an old one says nothing now. */
const PASSING: ReadonlySet<string> = new Set(["unreachable", "busy"]);
export const passes = (why: NotTaken): boolean => PASSING.has(why.reason);

/** Why a talk kept on `keeper` can't be allowed: it is too old to hold the
 *  talk to what its card would promise. */
export const tooOld = (keeper: HubAccount | undefined, n: Names): string =>
  keeper && !keeper.local
    ? `${keeper.label} needs updating before ${n.agent} can talk to ${n.peer} safely. Whoever runs it can update it.`
    : `This app needs updating before ${n.agent} can talk to ${n.peer} safely. Update it, then allow this.`;

/** Why the other hub takes no talk with this agent, by its reason: one Desk
 *  doesn't know, in the words of `keeper`, the hub that keeps the talk. */
export const notOffered = ({ reason, said }: NotTaken, n: Names, keeper: string): string => {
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
      return `${n.hub} no longer takes the key this computer has for it.`;
    case KEY_NOT_ALLOWED:
      return `${n.hub} doesn’t let Desk make its own key. An administrator there can allow it, or you can make a key there and paste it here.`;
    case KEY_NOT_MADE:
      return `Desk couldn’t get a new key from ${n.hub}. Try again, or make a key there and paste it here.`;
    case KEY_BY_HAND:
      return `${n.hub} has no way for Desk to make its own key. Make one there and paste it here if it lets you, or ask whoever runs it to turn that on.`;
    case KEY_REFUSED_AGAIN:
      return `${n.hub} refused the new key Desk made too. Whoever runs it can say why, or you can make a key there and paste it here.`;
    case KEY_ELSEWHERE:
      return `${n.hub} no longer takes the key ${keeper} has for it. That key is kept on ${keeper}, so it has to be replaced there, not from this computer.`;
    case NOT_LINKED_THERE:
      return `${keeper} isn’t linked to ${n.hub}, so ${n.agent} can’t reach ${n.peer} from there. This conversation is kept on ${keeper}, so the link has to be made there, not from this computer.`;
    case KEY_OTHER_ADDRESS:
      return `This computer’s link to ${n.hub} is to a different address from the workspace Desk is paired with, so Desk didn’t change its key. Pair Desk with the workspace the link is to.`;
    case "hub_refused":
      return `${n.hub} turned you away. Whoever runs it can say why.`;
    case "busy":
      return `${n.hub} is being asked too often. Try again in a few minutes.`;
    case "unusable":
      return `${n.hub} answered in a way Desk can’t use. Whoever runs it can look into it.`;
    case "unreachable":
      return `${n.hub} can’t be reached right now. Try again in a few minutes.`;
    default:
      return /\s/.test(said) ? said : `${n.hub} can’t take this conversation right now.`;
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
