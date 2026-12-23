import { hubCall } from "./client";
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

export interface SlackApi {
  workspaces(): Promise<SlackWorkspace[]>;
  keepReading(team: string, reading: SlackReading): Promise<SlackReading>;
  channels(team: string, cursor?: string): Promise<{ channels: SlackJoined[]; nextCursor: string | null }>;
  quote(id: string): Promise<SlackQuote>;
}

const workspacePath = (team: string, rest: string) => `/api/desk/slack/workspaces/${encodeURIComponent(team)}/${rest}`;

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
