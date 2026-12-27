import type { DeliveryKind, DeskPlace, HubAccount, ServerMessage } from "../chat/types";
import { pairedHub } from "../hub/net";
import { backoff, detach, keepAlive } from "../hub/socket";
import type { DeskSocket } from "../hub/transport";

// The hub link: one socket per paired hub (`/ws/desk`), over which the hub
// says one of your conversations gained a message outside a live turn — a
// reminder, a job's answer, a workflow's step — and that your floor or your
// plans' usage changed. Nothing rides it but the signal: the conversation is
// drained by cursor, and the floor read again, on every `hello` (whatever
// changed while the link was down) and on every signal.

/** A message a hub delivered into one of your conversations. */
export interface Delivered {
  agentId: string;
  channel: string;
  sessionId: string;
  messageId: string;
  kind: DeliveryKind;
  place: DeskPlace;
  spoken: boolean;
}

/** Why a hub has no link for Desk: it is too old to have one, or this computer
 *  is paired to it as nobody (`link_requires_identity`). */
export type Unlinked = "legacy" | "unlinked";

/** What a hub says changed of yours, beyond your conversations: its
 *  floor, plans' usage, how far you've read a DM or a thread of one (on
 *  another Desk), your notifications, a boss's work channels (one began a
 *  turn you didn't start there), your calendars, your Library (an item,
 *  or the data of a feed you watch), its pipelines (one moved), your talks
 *  between agents, your Slack drafts, how Desk looks on its computer, the
 *  voices of its agents, or a DM thread's replies, mark or unread
 *  (`threads`). */
export type Changed = "floor" | "usage" | "reads" | "notices" | "channels" | "threads" | "calendars" | "library" | "pipelines" | "talks" | "drafts" | "appearance" | "voices";

const CHANGED: Readonly<Record<string, Changed>> = {
  floor_changed: "floor",
  usage_changed: "usage",
  read_changed: "reads",
  notices_changed: "notices",
  channels_changed: "channels",
  threads_changed: "threads",
  calendars_changed: "calendars",
  library_changed: "library",
  pipelines_changed: "pipelines",
  talks_changed: "talks",
  drafts_changed: "drafts",
  appearance_changed: "appearance",
  voices_changed: "voices",
};

/** What the link frame `frame` says changed, if it says a change. */
export const changedOf = (frame: string): Changed | undefined => (Object.hasOwn(CHANGED, frame) ? CHANGED[frame] : undefined);

/** The conversation a change is in, where its frame names one. */
export interface ChangedIn {
  agentId: string;
  channel: string;
}

export interface LinkEvents {
  hello: (features: ReadonlySet<string>) => void;
  delivered: (d: Delivered) => void;
  changed: (what: Changed, at: ChangedIn | null) => void;
  /** The link dropped: until its next `hello`, nothing it would say is heard. */
  closed: () => void;
  unavailable: (why: Unlinked) => void;
}

/** The link's socket on a hub. It names no token: the native side puts
 *  the hub's in the handshake's header. */
export const LINK_PATH = "/ws/desk";

/** Whether hub `hub`, asked over HTTP, has no link: an older one answers a
 *  route it doesn't have with a 404 or its web page. Null when it doesn't
 *  answer. */
export const lacksLink = async (hub: HubAccount): Promise<boolean | null> => {
  try {
    const res = await pairedHub(hub).fetch("GET", LINK_PATH);
    return res.status === 404 || (res.ok && !(res.headers.get("content-type") ?? "").includes("json"));
  } catch {
    return null;
  }
};

const delivered = (m: ServerMessage): Delivered | null =>
  m.agent_id && m.channel && m.session_id && m.message_id && m.kind && m.place
    ? {
        agentId: m.agent_id,
        channel: m.channel,
        sessionId: m.session_id,
        messageId: m.message_id,
        kind: m.kind,
        place: m.place,
        spoken: m.spoken ?? false,
      }
    : null;

/** One hub's link, reconnecting with the same back-off as a conversation
 *  until closed, or until the hub turns out to have none. */
export class HubLink {
  private ws: DeskSocket | null = null;
  private closed = false;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private alive: ReturnType<typeof keepAlive> | undefined;

  constructor(
    readonly hub: HubAccount,
    private readonly events: LinkEvents,
    private readonly probe: (hub: HubAccount) => Promise<Unlinked | null>,
  ) {
    this.open();
  }

  private open() {
    const ws = pairedHub(this.hub).socket(LINK_PATH);
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.retry = 0;
      this.alive = keepAlive(ws);
    };
    ws.onmessage = (e) => {
      this.alive?.heard();
      let m: ServerMessage;
      try {
        m = JSON.parse(e.data as string) as ServerMessage;
      } catch {
        return;
      }
      if (m.type === "hello") this.events.hello(new Set(m.features ?? []));
      const d = m.type === "desk_delivered" ? delivered(m) : null;
      if (d) this.events.delivered(d);
      const changed = changedOf(m.type);
      if (changed) this.events.changed(changed, m.agent_id && m.channel ? { agentId: m.agent_id, channel: m.channel } : null);
    };
    ws.onclose = () => {
      this.alive?.stop();
      if (this.closed) return;
      if (opened) this.events.closed();
      void (opened ? Promise.resolve(null) : this.probe(this.hub)).then((why) => {
        if (this.closed) return;
        if (why) return this.events.unavailable(why);
        this.timer = setTimeout(() => this.open(), backoff(this.retry++));
      });
    };
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.alive?.stop();
    detach(this.ws);
  }
}
