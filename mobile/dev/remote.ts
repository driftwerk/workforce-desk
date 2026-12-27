import type { HubMessage } from "../../src/chat/history";
import { DESK_DM, threadParent } from "../../src/chat/types";
import type { Need } from "../../src/hub/types";
import type { Need as Item } from "../../src/needs/api";
import type { Reply, Say, StubFile, StubHub } from "./native";

/** What the workspace does with the next message it's sent, in place of
 *  answering it. */
export type Behaviour =
  /** Its connection is lost before anything is kept, or once it is. */
  | "lostBefore"
  | "lostAfter"
  /** Nothing is said of it, though the connection stays. */
  | "silent"
  | "busy"
  | { refused: string }
  /** Kept, then its turn fails: `row`, with the failure kept too. */
  | { fails: string; row: boolean }
  /** Its turn is over with nothing kept. */
  | "vanishes"
  | { command: string }
  /** Its agent works on it until the test goes on with `write` and `end`. */
  | "works";

interface Chat {
  type: string;
  content: string;
  channel?: string;
  session_id: string;
  agent_id: string;
  turn_ref: string;
  desk: { message: string };
  attachments?: { filename: string; mime_type: string; artifact_id: string }[];
}

interface Socket {
  session: string;
  path: string;
  agent: string;
  channel: string;
  say: Say;
}

interface Turn {
  ref: string;
  agent: string;
  /** Its DM's where none is said. */
  channel?: string;
  id: string;
  text: string;
}

const FEATURES = ["desk.place", "desk.stream", "desk.queue", "desk.client_ids"];

const FOUND = "desk.threads_search";

/** What of `all` is around message `id`, at most `limit` of it, as a hub
 *  answers. */
export const aroundIn = (all: readonly HubMessage[], id: string, limit: number): { messages: HubMessage[]; more: boolean; more_after: boolean } => {
  const at = all.findIndex((m) => m.id === id);
  if (at < 0) return { messages: [], more: false, more_after: false };
  const from = Math.max(0, at - Math.floor((limit - 1) / 2));
  const until = Math.min(all.length, from + limit);
  return { messages: all.slice(from, until), more: from > 0, more_after: until < all.length };
};

/** Where what's said with `agent` on `channel` is kept: its DM's, or a
 *  thread's. */
const keptAt = (agent: string, channel: string | null): string => {
  const parent = channel && threadParent(channel);
  return parent ? `${agent}#${parent}` : agent;
};

/** A workspace, as the phone of one person connected to it is answered. */
export class RemoteHub {
  agents: { id: string; name: string; default?: boolean; takesPhoneMessages?: boolean }[];
  /** What its sessions and agents stopped on for the person; null where it
   *  keeps no such thing. */
  needs: Need[] | null = [];
  /** The person's list; null where it refuses it to a phone. */
  items: Item[] | null = null;
  /** Whether it says that it keeps a list. */
  keepsList = false;
  /** What was said with each agent, by its id, and in each thread of it by
   *  `<agent>#<message>`. */
  readonly dms: Record<string, HubMessage[]> = {};
  features = FEATURES;
  /** What its link says it can do besides deliveries and the list. */
  link: string[] = [];
  /** The threads of each agent's DM, by its id, as it lists them. */
  readonly threads: Record<string, object[]> = {};
  /** What a search of every thread finds, whatever is searched for. */
  found: object[] = [];
  /** What it does with the next messages. */
  readonly does: Behaviour[] = [];
  /** Every frame a phone sent it, but the pings. */
  readonly heard: Record<string, unknown>[] = [];
  /** What a request is answered with, whatever it holds. */
  fails: Reply | "lost" | null = null;
  /** Whether a turn that is stopped had its message kept. */
  keepsStopped = true;
  /** Whether a turn it's asked to stop does. */
  stops = true;
  /** Whether it keeps conversations for Desk, and has a link: an older one
   *  answers with its web page. */
  hasConversations: true | "page" | "notFound" = true;
  hasLink = true;
  /** The messages it holds as answered, by something it doesn't show. */
  readonly answeredUnseen = new Set<string>();
  /** Whether its agents are bosses, that take words into work of their own. */
  isBoss = false;
  /** How often a conversation was begun anew. */
  private begun = 0;
  turn: Turn | null = null;
  /** What it does with the next files it's given, in place of taking them. */
  readonly takes: (Reply | "lost" | "lostAfter")[] = [];
  /** What taking a file waits for. */
  opensFiles: Promise<void> = Promise.resolve();
  /** The files it has, by their ids. */
  readonly files = new Map<string, StubFile>();
  private readonly sockets = new Set<Socket>();

  constructor(
    readonly name: string,
    agents: RemoteHub["agents"] = [{ id: "scout", name: "Scout", default: true }],
    private readonly cut: () => void = () => undefined,
  ) {
    this.agents = agents;
  }

  /** Begins the conversation with `agent` anew. */
  renew(agent: string): void {
    this.dms[agent] = [];
    this.begun++;
  }

  as(): StubHub {
    return {
      fetch: (method, path) => this.answer(method, new URL(path, "https://hub.example.com")),
      hasAgent: (agent) => this.hasAgent(agent),
      upload: async (_agent, { name, type, size, preview }) => {
        await this.opensFiles;
        const does = this.takes.shift();
        if (does && does !== "lostAfter") return does;
        const id = `${this.name}-file-${this.files.size + 1}`;
        this.files.set(id, { type, data: preview ?? "words" });
        return does ? "lost" : { status: 201, body: { artifact_id: id, media_type: type, filename: name, size, thumbnail_url: null, session_id: "s" } };
      },
      file: (id) => this.files.get(id) ?? null,
      lacks: (path) => path === "/ws/desk" && !this.hasLink,
      socket: (path, say) => {
        const url = new URL(path, "https://hub.example.com");
        const agent = url.searchParams.get("agent_id") ?? "";
        const channel = url.searchParams.get("channel") ?? DESK_DM;
        const socket = { path: url.pathname, agent, channel, say, session: this.sessionOf(agent, channel) };
        this.sockets.add(socket);
        if (url.pathname === "/ws/desk") say({ type: "hello", features: ["desk.deliveries", ...(this.keepsList ? ["desk.needs_you"] : []), ...this.link] });
        else say({ type: "connected", session_id: socket.session, features: this.features });
        if (url.pathname === "/ws" && this.turn?.agent === agent && (this.turn.channel ?? DESK_DM) === channel) say(this.frame({ type: "turn_snapshot", text: this.turn.text, status: "writing" }));
        return { closes: () => this.sockets.delete(socket), hears: (frame) => this.hear(agent, frame as Chat) };
      },
    };
  }

  private hasAgent(agent: string): boolean {
    return this.agents.some((a) => a.id === agent);
  }

  private sessionOf(agent: string, channel = DESK_DM): string {
    return `${this.name}-${agent}${channel === DESK_DM ? "" : `-${channel}`}${this.begun ? `-${this.begun}` : ""}`;
  }

  private answer(method: string, { pathname, searchParams }: URL): Reply {
    if (this.fails === "lost") throw "The connection was lost.";
    if (this.fails) return this.fails;
    if (method === "GET" && pathname === "/api/agents") return { status: 200, body: { agents: this.agents } };
    if (method === "GET" && pathname === "/api/desk/floor") return this.floor();
    if (method === "GET" && pathname === "/api/desk/threads/search") return this.link.includes(FOUND) ? { status: 200, body: { threads: this.found, more: false } } : { status: 404, body: { error: "not found" } };
    if (method === "GET" && pathname === "/api/desk/needs-you") return this.items ? { status: 200, body: { items: this.items } } : { status: 403, body: { error: "forbidden" } };
    if (pathname === "/ws/desk") return this.hasLink ? { status: 426 } : { status: 404 };
    if (this.hasConversations === "page") return { status: 200, page: "<!doctype html>" };
    if (this.hasConversations === "notFound") return { status: 404, body: { error: "not found" } };
    const [, at, what] = /^\/api\/desk\/conversations\/([^/]+)(?:\/(\w+))?$/.exec(pathname) ?? [];
    const agent = decodeURIComponent(at ?? "");
    if (!this.hasAgent(agent)) return { status: 404, body: { error: `no agent named "${agent}"` } };
    if (method === "PUT" && what === "read") return { status: 204 };
    if (what === "threads") return { status: 200, body: { threads: this.threads[agent] ?? [] } };
    if (what === "search") {
      const q = (searchParams.get("q") ?? "").toLowerCase();
      const matches = this.saidWith(agent).filter((m) => (m.text ?? "").toLowerCase().includes(q)).reverse();
      return { status: 200, body: { matches: matches.map((m) => ({ id: m.id, from: m.from === "user" ? "user" : "agent", excerpt: m.text, at: m.at })), more: false } };
    }
    const all = this.saidWith(keptAt(agent, searchParams.get("channel")));
    const around = searchParams.get("around");
    if (around) return { status: 200, body: aroundIn(all, around, Number(searchParams.get("limit") ?? 100)) };
    const before = searchParams.get("before");
    const until = before ? all.findIndex((m) => m.id === before) : all.length;
    const from = Math.max(0, until - Number(searchParams.get("limit") ?? 50));
    return { status: 200, body: { messages: all.slice(from, until), more: from > 0 } };
  }

  private floor(): Reply {
    if (!this.needs) return { status: 404, body: { error: "no_floor" } };
    const { needs } = this;
    const working = this.agents.map(({ id, name }) => ({ who: { kind: "agent", id, name, engine: null }, place: { kind: "dm" }, since: new Date().toISOString() }));
    return { status: 200, body: { asOf: new Date().toISOString(), needs, working, done: [], lanes: [], bosses: [], counts: {}, more: { done: 0, lanes: 0 } } };
  }

  /** Has what waits on the person there change, and says so. */
  asks(change: { needs?: Need[]; items?: Item[] }): void {
    Object.assign(this, change);
    [...this.sockets].filter((s) => s.path === "/ws/desk").forEach((s) => s.say({ type: "floor_changed" }));
  }

  /** How many connections there are to `agent`'s conversation. */
  connectedTo(agent: string): number {
    return [...this.sockets].filter((s) => s.path === "/ws" && s.agent === agent).length;
  }

  saidWith(agent: string): HubMessage[] {
    return this.dms[agent] ?? [];
  }

  /** What the person asked `agent`, as it was kept. */
  askedOf(agent: string): string[] {
    return this.saidWith(agent).flatMap((m) => (m.from === "user" ? [m.text ?? ""] : []));
  }

  keep(agent: string, row: Partial<HubMessage>): void {
    const id = crypto.randomUUID();
    this.dms[agent] = [...this.saidWith(agent), { id, from: "assistant", text: "", at: new Date().toISOString(), ...row }];
  }

  private keepAsked(agent: string, { content, desk: { message }, attachments = [] }: Chat): void {
    const files = attachments.map((f) => ({ artifact_id: f.artifact_id, media_type: f.mime_type, filename: f.filename, size: 1_000, width: 4, height: 3 }));
    if (!this.saidWith(agent).some((m) => m.client_id === message)) this.keep(agent, { from: "user", text: content, client_id: message, ...(files.length > 0 && { attachments: files }) });
  }

  /** Says `frame` to every connection to `agent`'s conversation on `channel`. */
  say(agent: string, frame: object, channel = DESK_DM): void {
    const session = this.sessionOf(agent, channel);
    [...this.sockets].filter((s) => s.path === "/ws" && s.agent === agent && s.session === session).forEach((s) => s.say({ session_id: session, ...frame }));
  }

  /** Says `frame` to every connection there is, as it's of nobody. */
  sayToAll(frame: object): void {
    this.sockets.forEach((s) => s.say(frame));
  }

  /** Something came into the conversation with `agent` without a turn. */
  deliver(agent: string, text: string): void {
    this.keep(agent, { text });
    const signal = { type: "desk_delivered", agent_id: agent, channel: "desk", session_id: "s", message_id: "m", kind: "scheduled", place: { kind: "dm" } };
    [...this.sockets].filter((s) => s.path === "/ws/desk").forEach((s) => s.say(signal));
  }

  private frame(frame: object): object {
    return { session_id: this.sessionOf(this.turn!.agent, this.turn!.channel), turn_ref: this.turn!.ref, id: this.turn!.id, ...frame };
  }

  /** Its turn for `agent` goes on: by itself with no `ref`. */
  begin(agent: string, ref: string, channel = DESK_DM): void {
    this.turn = { ref, agent, channel, id: crypto.randomUUID(), text: "" };
    this.say(agent, this.frame({ type: "stream_start" }), channel);
  }

  write(text: string): void {
    this.turn!.text += text;
    this.say(this.turn!.agent, this.frame({ type: "stream_delta", content: text }), this.turn!.channel);
  }

  /** Its turn ends, with what it wrote kept. */
  end(): void {
    const { agent, channel = DESK_DM, id, text } = this.turn!;
    const end = this.frame({ type: "turn_end" });
    if (text) this.keep(keptAt(agent, channel), { id, text });
    this.turn = null;
    this.say(agent, end, channel);
  }

  /** Whether it was asked the message `id` before, and answers it or something else, or has. */
  private isAsked(conversation: string, id: string): boolean {
    const at = this.saidWith(conversation).findIndex((m) => m.client_id === id);
    const isAnswered = at >= 0 && this.saidWith(conversation).slice(at + 1).some((m) => m.from !== "user");
    return this.answeredUnseen.has(id) || isAnswered || (at >= 0 && !!this.turn && keptAt(this.turn.agent, this.turn.channel ?? null) === conversation);
  }

  private hear(agent: string, frame: Chat): void {
    if (frame.type === "ping") return this.sayToAll({ type: "pong" });
    this.heard.push(frame as unknown as Record<string, unknown>);
    if (frame.type === "cancel") {
      if (!this.stops) return;
      if (!this.keepsStopped) this.dms[agent] = [];
      this.turn = null;
      return;
    }
    if (frame.type !== "chat") return;
    const { turn_ref, desk, content, channel = DESK_DM } = frame;
    const at = keptAt(agent, channel);
    const tell = (said: object): void => this.say(agent, { turn_ref, ...said }, channel);
    const does = this.does.shift();
    if (does === "lostBefore") return this.cut();
    if (this.isAsked(at, desk.message)) return tell({ type: "turn_end" });
    if (this.isBoss) {
      this.keep(at, { from: "user", text: content, client_id: `dm:${desk.message}` });
      return tell({ type: "turn_end" });
    }
    if (this.turn || does === "busy") return tell({ type: "error", content: "busy" });
    tell({ type: "typing" });
    if (does === "silent") return;
    if (does === "vanishes") return tell({ type: "turn_end" });
    if (typeof does === "object" && "refused" in does) return tell({ type: "error", content: does.refused });
    if (typeof does === "object" && "command" in does) {
      tell({ type: "stream_start" });
      tell({ type: "stream_delta", content: does.command });
      tell({ type: "turn_end", command: true });
      if (content === "/new") this.renew(agent);
      return;
    }
    this.keepAsked(at, frame);
    if (does === "lostAfter") return this.cut();
    if (typeof does === "object") {
      if (does.row) this.keep(at, { text: does.fails, mark: { failed: true, in_reply_to: desk.message } as HubMessage["mark"] });
      tell({ type: "error", content: does.fails });
      return tell({ type: "turn_end" });
    }
    this.begin(agent, turn_ref, channel);
    if (does === "works") return;
    this.write(`${this.name} heard: ${content}`);
    this.end();
  }
}
