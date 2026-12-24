import { HubError, hubCall } from "./client";
import type { HubRef } from "./net";

/** The Slack workspaces the person signed in to on the local hub, and what
 *  they let agents read in each, as `GET /api/desk/slack` lists them. The
 *  sign-in itself is a Connections one; its token never comes back. */

/** A channel the person chose for agents to read. */
export interface SlackChannel {
  id: string;
  name: string;
}

/** What agents may read in a workspace: nothing until the person says. */
export interface SlackReading {
  dms: boolean;
  mentions: boolean;
  channels: SlackChannel[];
}

export interface SlackWorkspace {
  team: string;
  name: string;
  user: string;
  url: string | null;
  connection: string;
  reading: SlackReading;
  /** Desk may post for the person here: their sign-in has Slack's sending
   *  scopes. */
  sends: boolean;
}

/** A channel the person is in, offered to choose. */
export interface SlackJoined {
  id: string;
  name: string;
  private: boolean;
}

/** A Slack message an agent showed the person, as it was read. */
export interface SlackQuote {
  id: string;
  team: string;
  channel: string;
  channelName: string | null;
  ts: string;
  author: string;
  text: string;
  permalink: string;
  direct: boolean;
  mentionsMe: boolean;
  replies: number;
}

/** Who a post is from: the person, with their own sign-in, or the agent,
 *  with its own Slack bot. */
export type SlackVoice = "person" | "agent";

/** Where a draft is: waiting on the person, going, gone, put away, or
 *  sent where Slack never said whether it took it. */
export type DraftState = "held" | "sending" | "sent" | "discarded" | "unsure";

/** A message an agent asked to post, kept for the person to send. */
export interface SlackDraft {
  id: string;
  agent: string;
  voice: SlackVoice;
  team: string;
  workspace: string;
  channel: string | null;
  target: string;
  targetName: string;
  direct: boolean;
  threadTs: string | null;
  quote: string | null;
  text: string;
  state: DraftState;
  why: string | null;
  sentTs: string | null;
  permalink: string | null;
  createdAt: string;
  updatedAt: string;
}

/** What the person said about agents posting somewhere without asking. */
export type SendRuleKind = "ask" | "send" | "never";

export interface SendRule {
  team: string;
  target: string;
  targetName: string;
  voice: SlackVoice;
  rule: SendRuleKind;
}

/** A workspace an agent's own Slack bot is in, as the hub's Slack has it. */
export interface BotWorkspace {
  workspace_id: string;
  connected: boolean;
  bot_name: string | null;
  bot_user_id: string | null;
  reason: string | null;
}

/** An agent and its own Slack bot. */
export interface AgentBot {
  agent: string;
  name: string;
  workspaces: BotWorkspace[];
  /** A bot token pasted before is kept for it, or for every agent. */
  pasted: boolean;
}

/** A draft that had moved before the person's answer reached it. */
export class DraftSettled extends Error {
  constructor(readonly draft: SlackDraft) {
    super("That draft was answered already.");
  }
}

export interface SlackApi {
  workspaces(): Promise<SlackWorkspace[]>;
  keepReading(team: string, reading: SlackReading): Promise<SlackReading>;
  channels(team: string, cursor?: string): Promise<{ channels: SlackJoined[]; nextCursor: string | null }>;
  quote(id: string): Promise<SlackQuote>;
  draft(id: string): Promise<SlackDraft>;
  /** Sends draft `id`, as edited when `text` is given; `always` lets its
   *  agent post there without asking from now on. */
  send(id: string, text?: string, always?: boolean): Promise<SlackDraft>;
  discard(id: string): Promise<SlackDraft>;
  restore(id: string): Promise<SlackDraft>;
  rules(): Promise<SendRule[]>;
  keepRule(rule: SendRule): Promise<SendRule>;
  bots(): Promise<{ agents: AgentBot[]; running: boolean }>;
}

const workspacePath = (team: string, rest: string) => `/api/desk/slack/workspaces/${encodeURIComponent(team)}/${rest}`;

const draftPath = (id: string, rest = "") => `/api/desk/slack/drafts/${encodeURIComponent(id)}${rest}`;

/** Draft `id` once `move` moved it; one that had moved already comes back
 *  as [`DraftSettled`], read again to say where it stands. */
const moving = async (hub: HubRef, id: string, move: Promise<{ draft: SlackDraft }>): Promise<SlackDraft> => {
  try {
    return (await move).draft;
  } catch (e) {
    if (!(e instanceof HubError && e.status === 409)) throw e;
    throw new DraftSettled((await hubCall<{ draft: SlackDraft }>(hub, "GET", draftPath(id))).draft);
  }
};

/** Slack reading on `hub`, asked as the person. */
export const slackOf = (hub: HubRef): SlackApi => ({
  workspaces: async () => (await hubCall<{ workspaces?: SlackWorkspace[] }>(hub, "GET", "/api/desk/slack")).workspaces ?? [],
  keepReading: async (team, reading) => (await hubCall<{ reading: SlackReading }>(hub, "PUT", workspacePath(team, "reading"), reading)).reading,
  channels: async (team, cursor) => {
    const got = await hubCall<{ channels?: SlackJoined[]; nextCursor?: string | null }>(
      hub,
      "GET",
      `${workspacePath(team, "channels")}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    return { channels: got.channels ?? [], nextCursor: got.nextCursor ?? null };
  },
  quote: (id) => hubCall<SlackQuote>(hub, "GET", `/api/desk/slack/quotes/${encodeURIComponent(id)}`),
  draft: async (id) => (await hubCall<{ draft: SlackDraft }>(hub, "GET", draftPath(id))).draft,
  send: (id, text, always) =>
    moving(hub, id, hubCall(hub, "POST", draftPath(id, "/send"), { ...(text === undefined ? {} : { text }), always: !!always })),
  discard: (id) => moving(hub, id, hubCall(hub, "POST", draftPath(id, "/discard"))),
  restore: (id) => moving(hub, id, hubCall(hub, "POST", draftPath(id, "/restore"))),
  rules: async () => (await hubCall<{ rules?: SendRule[] }>(hub, "GET", "/api/desk/slack/sending")).rules ?? [],
  keepRule: async (rule) => (await hubCall<{ rule: SendRule }>(hub, "PUT", "/api/desk/slack/sending", rule)).rule,
  bots: async () => {
    const got = await hubCall<{ agents?: AgentBot[]; running?: boolean }>(hub, "GET", "/api/desk/slack/bots");
    return { agents: got.agents ?? [], running: !!got.running };
  },
});

/** When a Slack message was posted, from its `ts` (seconds since 1970). */
export const postedAt = (ts: string): Date | null => {
  const secs = Number(ts.split(".")[0]);
  return Number.isFinite(secs) && secs > 0 ? new Date(secs * 1000) : null;
};

/** Where `href` goes, when it is Slack's own: never a link to elsewhere. */
export const slackLink = (href: string): string | null => {
  try {
    const url = new URL(href);
    return url.protocol === "https:" && (url.hostname === "slack.com" || url.hostname.endsWith(".slack.com")) ? url.href : null;
  } catch {
    return null;
  }
};
