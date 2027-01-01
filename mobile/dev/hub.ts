import type { BossView, DecideRef, DialogQuestion, FloorView, LineMessage, Need, Session, Work } from "../../src/hub/types";
import type { Need as Item } from "../../src/needs/api";
import type { HubMessage } from "../../src/chat/history";
import { threadParent } from "../../src/chat/types";
import type { Said } from "../src/talk";
import type { Carried } from "../src/outbox";
import { tells } from "./data";
import type { Reply, Say, StubFile, StubHub } from "./native";
import { aroundIn } from "./remote";
import { HubVoices } from "./voices";

/** What a computer's hub holds for one person. */
export interface Person {
  sessions: Session[];
  needs: Need[];
  items: Item[];
  bosses: BossView[];
  /** What was said with the first of the bosses. */
  messages: HubMessage[];
  /** What was said with each other agent, by its id. */
  dms: Record<string, HubMessage[]>;
  /** Their agents, one of them theirs by default. */
  agents: { id: string; name: string; default: boolean; takesPhoneMessages?: boolean }[];
  /** What was said in each session, by its id. */
  talks: Record<string, Said[]>;
  /** Each session's line, by its id. */
  lines: Record<string, LineMessage[]>;
  /** Who works on what now. */
  working: Work[];
}

/** How Desk looks on the computer, as its hub hands it to every phone. */
export type Handed = { chosen: unknown; night: unknown; day: unknown };

const ok = (body: unknown): Reply => ({ status: 200, body });
const refused = (status: number, error: string, code?: string): Reply => ({ status, body: { error, ...(code ? { code } : {}) } });

/** A hub that several people share, answering each phone as its own
 *  person alone. */
export class SharedHub {
  /** What it does with the next messages, in place of keeping them. */
  readonly says: (Reply | "lost" | "keptButLost")[] = [];
  /** What it does with the next messages to a session, or answers to one. */
  readonly tells: (Reply | "lost" | "keptButLost")[] = [];
  /** Requests it takes Face ID to allow. */
  readonly needFaceId = new Set<string>();
  /** What it answers a route (`GET /api/desk/floor`) with, whatever it holds. */
  readonly fails = new Map<string, Reply>();
  /** What a route's answer, as it was when asked, waits for on its way. */
  readonly holds = new Map<string, Promise<void>>();
  /** What it says it can do. */
  readonly features = new Set(["desk.conversation", "desk.appearance", "desk.phone_voices", "desk.phone_files"]);
  /** The voices of its agents. */
  readonly voices = new HubVoices();
  /** Whether it has yet to say so. */
  silent = false;
  /** The threads of each agent's DM, by its id, as it lists them. */
  readonly threads: Record<string, object[]> = {};
  /** What each dialog asks, by its request. */
  readonly dialogs = new Map<string, readonly DialogQuestion[]>();
  /** What it answers a session's conversation with, in place of it. */
  readonly talkAnswers: Reply[] = [];
  /** How an item acted on stays in the list; without it, it leaves. */
  settles: Partial<Item> | null = null;
  /** How far its clock is ahead of the phone's, as good as never by nothing. */
  ahead = 1_300;
  /** How often it said what time it is: the way there takes longer or shorter
   *  each time. */
  private read = 0;
  /** The files it has, by the ids phones gave them, and what it does with the
   *  next ones. */
  readonly files = new Map<string, StubFile & { shown: Carried }>();
  readonly takes: (Reply | "lost" | "lostAfter")[] = [];
  private appearance: Handed | null = null;
  private readonly listeners = new Map<string, Set<{ path: string; say: Say }>>();

  constructor(readonly people: Record<string, Person>) {}

  /** The hub as `person`'s phone is answered. */
  as(person: string): StubHub {
    return {
      fetch: async (method, path, body) => {
        const url = new URL(path, "https://computer.invalid");
        const route = `${method} ${url.pathname}`;
        const said = new Promise<Reply>((answered) => answered(this.fails.get(route) ?? this.answer(person, method, url, body)));
        await Promise.allSettled([said, this.holds.get(route)]);
        return said;
      },
      hasAgent: (agent) => this.hasAgent(person, agent),
      upload: (_agent, { id, name, type, size, preview }) => {
        if (!this.features.has("desk.phone_files")) return { status: 403, body: { error: "A phone can't do that. Do it in Desk on your computer.", code: "phone_not_allowed" } };
        const does = this.takes.shift();
        if (does && does !== "lostAfter") return does;
        const shown = { artifact_id: `at-${id}`, media_type: type, filename: name, size, width: 4, height: 3 };
        this.files.set(id, { type, data: preview ?? "words", shown });
        return does ? "lost" : ok(shown);
      },
      takeBack: (ids) => ids.forEach((id) => this.files.delete(id)),
      file: (artifact) => [...this.files.values()].find((f) => f.shown.artifact_id === artifact) ?? null,
      socket: (path, say) => {
        const heard = this.listeners.get(person) ?? new Set();
        this.listeners.set(person, heard);
        const socket = { path, say };
        heard.add(socket);
        if (path === "/api/desk/events") say({ type: "snapshot", sessions: this.people[person]!.sessions, restore: [], rooms: [] });
        if (path === "/ws/desk" && !this.silent) this.greet(say);
        return () => heard.delete(socket);
      },
    };
  }

  private greet(say: Say): void {
    say({ type: "hello", features: [...this.features] });
  }

  /** Says what it can do after all. */
  speak(): void {
    this.silent = false;
    this.listeners.forEach((heard) => heard.forEach(({ path, say }) => path === "/ws/desk" && this.greet(say)));
  }

  /** Changes what `person` has, and says so to their phones. */
  change(person: string, change: (was: Person) => Partial<Person>): void {
    const was = this.people[person]!;
    const now = { ...was, ...change(was) };
    this.people[person] = now;
    this.listeners.get(person)?.forEach(({ path, say }) => {
      if (path === "/ws/desk") say({ type: "floor_changed" });
      else if (now.sessions !== was.sessions) say({ type: "snapshot", sessions: now.sessions, restore: [], rooms: [] });
    });
  }

  /** Desk hands over how it looks. */
  look(appearance: Handed): void {
    this.appearance = appearance;
    this.tellAll("appearance_changed");
  }

  /** Tells every phone what changed. */
  tellAll(type: string): void {
    this.listeners.forEach((heard) => heard.forEach(({ path, say }) => path === "/ws/desk" && say({ type })));
  }

  private voiced(method: string, path: string, body: unknown): Reply {
    const { reply, changed } = this.voices.answer(`${method} ${path}`.trim(), body);
    if (changed) this.tellAll("voices_changed");
    return reply;
  }

  private floor({ needs, bosses, working }: Person): FloorView {
    return {
      asOf: new Date(Date.now() + this.ahead - (this.read++ % 5) * 7).toISOString(),
      needs,
      bosses,
      working,
      done: [],
      lanes: [],
      counts: {} as FloorView["counts"],
      more: { done: 0, lanes: 0 },
    };
  }

  /** What `person` and `agent` said to each other. */
  saidWith(person: string, agent: string): HubMessage[] {
    const { bosses, messages, dms } = this.people[person]!;
    return dms[agent] ?? (agent === bosses[0]?.agent ? messages : []);
  }

  private hasAgent(person: string, agent: string): boolean {
    const { agents, bosses } = this.people[person]!;
    return agents.some((a) => a.id === agent) || bosses.some((b) => b.agent === agent);
  }

  private say(person: string, agent: string, { id, text, files = [] }: { id: string; text: string; files?: string[] }): Reply {
    const next = this.says.shift();
    if (next === "lost") throw "The connection was lost.";
    if (next && next !== "keptButLost") return next;
    const attachments = files.flatMap((f) => this.files.get(f)?.shown ?? []);
    if (attachments.length < files.length) return refused(409, "A file of this message isn't here any more. Attach it again.");
    const client_id = `theirs:phone:0:${id}`;
    const was = this.saidWith(person, agent);
    const said = was.some((m) => m.client_id === client_id)
      ? was
      : [...was, { id: crypto.randomUUID(), from: "user", text, at: new Date().toISOString(), client_id, ...(files.length > 0 && { attachments }) }];
    this.change(person, ({ bosses, dms }) => (agent === bosses[0]?.agent && !dms[agent] ? { messages: said } : { dms: { ...dms, [agent]: said } }));
    if (next === "keptButLost") throw "The connection was lost.";
    return ok({ kept: true });
  }

  /** How message `id` on `session`'s line stands now, or a new one. */
  tellLine(person: string, session: string, message: LineMessage): LineMessage {
    const was = this.people[person]!.lines[session] ?? [];
    const now = was.some((m) => m.id === message.id) ? was.map((m) => (m.id === message.id ? message : m)) : [...was, message];
    this.change(person, ({ lines }) => ({ lines: { ...lines, [session]: now } }));
    this.listeners.get(person)?.forEach(({ path, say }) => path === "/api/desk/events" && say({ type: "line", message }));
    return message;
  }

  /** Does `act` with what the person gave a session, as the next of `tells`
   *  has it. */
  private taking(act: () => Reply): Reply {
    const next = this.tells.shift();
    if (next === "lost") throw "The connection was lost.";
    if (next && next !== "keptButLost") return next;
    const done = act();
    if (next === "keptButLost") throw "The connection was lost.";
    return done;
  }

  private answerLine(person: string, ask: string, act: string, text: string): Reply {
    const { needs, sessions, lines } = this.people[person]!;
    if (act === "now") {
      const at = sessions.find((s) => lines[s.id]?.some((m) => m.id === ask))!.id;
      const message = lines[at]!.find((m) => m.id === ask)!;
      return ok(this.tellLine(person, at, { ...message, waiting: "next_call", actions: [] }));
    }
    const need = needs.find((n) => n.id === `line:${ask}`);
    if (!need) return refused(409, "Already answered.");
    this.change(person, () => ({ needs: needs.filter((n) => n !== need) }));
    return ok(act === "answer" ? this.tellLine(person, need.who.id, tells(`answer-${ask}`, need.who.id, text, { kind: "answer" })) : tells(ask, need.who.id, need.ask));
  }

  private ofSession(person: string, method: string, id: string, act: string, body: unknown): Reply {
    const { sessions, lines, needs } = this.people[person]!;
    const session = sessions.find((s) => s.id === id);
    if (!session) return refused(404, "There's no such session.");
    const turn = (change: Partial<Session>): Reply => {
      this.change(person, () => ({
        sessions: sessions.map((s) => (s === session ? { ...s, ...change } : s)),
        needs: needs.filter((n) => n.who.id !== id || !/^(wait|question):/.test(n.id)),
      }));
      return ok({ ...session, ...change });
    };
    switch (`${method} ${act}`) {
      case "GET line":
        return ok((lines[id] ?? []).slice(-200));
      case "POST line":
        return this.taking(() => {
          const { text, id: message, need } = body as { text: string; id?: string; need?: string };
          const had = message && lines[id]?.find((m) => m.id === message);
          if (had) return ok(had);
          if (need && !needs.some((n) => n.id === need)) return refused(409, "The session is asking something else now.", "phone_request_changed");
          const isBusy = session.state === "working";
          const row = tells(message ?? `${id}-line-${(lines[id] ?? []).length}`, id, text, {
            at: new Date(Date.now() + this.ahead).toISOString(),
            delivery: session.live ? "queued" : "held",
            ...(isBusy ? { waiting: "working" as const, actions: ["send_now" as const] } : {}),
          });
          if (needs.some((n) => n.who.id === id && n.id.startsWith("question:"))) turn({ state: "working" });
          return { status: 201, body: this.tellLine(person, id, row) };
        });
      case "POST interrupt":
        return turn({ state: "done", pending: null, currentTool: null });
      case "POST asked/dismiss":
        return turn({ state: "done" });
      case "POST resume":
        return turn({ state: "idle", live: true });
      default:
        return refused(403, "This phone can't do that.", "phone_not_allowed");
    }
  }

  private dialog(person: string, method: string, id: string, approval: string): Reply {
    const { sessions } = this.people[person]!;
    const [asked, session] = [this.dialogs.get(approval), sessions.find((s) => s.id === id)];
    if (session?.pending?.id !== approval) return refused(409, "Already answered.");
    if (!asked) return refused(409, "It asks this in its terminal.");
    if (method === "GET") return ok({ questions: asked });
    return this.taking(() => {
      this.change(person, ({ needs }) => ({
        sessions: sessions.map((s) => (s === session ? { ...s, state: "working", pending: null } : s)),
        needs: needs.filter((n) => !n.id.endsWith(`:${approval}`)),
      }));
      return { status: 204 };
    });
  }

  private decide(person: string, { at, choice }: { at: DecideRef; choice: string }): Reply {
    const { revision, ...asked } = at as DecideRef & { revision?: string };
    const same = (n: Need) => n.answer.kind === "decide" && JSON.stringify(n.answer.at) === JSON.stringify(asked);
    const need = this.people[person]!.needs.find(same);
    if (!need) return refused(409, "already_answered");
    if (choice.startsWith("allow") && (asked.kind === "session" || asked.kind === "codex")) {
      if (!need.request?.whole || !revision) return refused(403, "Allow it in Desk on your computer.", "phone_request_not_shown");
      if (revision !== need.request.revision) return refused(409, "It asks something else now.", "phone_request_changed");
    }
    if (choice.startsWith("allow") && this.needFaceId.has(need.id))
      return refused(
        403,
        "This can't be undone, or Desk can't tell what it does, so it can't be allowed from a phone yet. Allow it in Desk on your computer.",
        "phone_needs_face_id",
      );
    this.change(person, ({ needs }) => ({ needs: needs.filter((n) => n !== need) }));
    return { status: 204 };
  }

  private page(person: string, agent: string, query: URLSearchParams): Reply {
    const thread = threadParent(query.get("channel") ?? "");
    const messages = thread ? (this.people[person]!.dms[`${agent}#${thread}`] ?? []) : this.saidWith(person, agent);
    const around = query.get("around");
    if (around) return ok(aroundIn(messages, around, Number(query.get("limit") ?? 100)));
    const before = query.get("before");
    const until = before ? messages.findIndex((m) => m.id === before) : messages.length;
    const from = Math.max(0, until - Number(query.get("limit") ?? 50));
    return ok({ messages: messages.slice(from, until), more: from > 0 });
  }

  private talk(person: string, session: string, query: URLSearchParams): Reply {
    const next = this.talkAnswers.shift();
    if (next) return next;
    if (!this.people[person]!.sessions.some((s) => s.id === session)) return refused(404, "There's no such session.", "no_session");
    const said = this.people[person]!.talks[session] ?? [];
    const before = query.get("before");
    const until = before ? said.findIndex((m) => m.id === before) : said.length;
    if (until < 0) return refused(409, "That record was replaced.", "transcript_replaced");
    const from = Math.max(0, until - Number(query.get("limit") ?? 50));
    return ok({ messages: said.slice(from, until), before: from > 0 ? said[from]!.id : null });
  }

  private answer(person: string, method: string, { pathname, searchParams }: URL, body: unknown): Reply {
    const mine = this.people[person]!;
    const route = `${method} ${pathname}`;
    const act = /^POST \/api\/desk\/needs-you\/([^/]+)\/(\w+)$/.exec(route);
    if (act) {
      const id = decodeURIComponent(act[1]!);
      const item = mine.items.find((i) => i.id === id);
      if (!item) return refused(404, "That is gone.");
      const { revision, answer } = body as { revision?: string; answer?: string };
      if (revision && revision !== item.revision) return refused(409, "This changed since you read it: read it again, then answer.", "item_reworded");
      if (act[2] === "answer" && this.needFaceId.has(id) && !/^(no|deny|keep|don't)/i.test(answer ?? ""))
        return refused(403, "Approving this can't be done from a phone yet. Approve it in Desk on your computer.", "phone_needs_face_id");
      const settles = act[2] === "wake" ? { state: "open" as const } : this.settles;
      this.change(person, ({ items }) => ({ items: items.flatMap((i) => (i !== item ? [i] : settles ? [{ ...i, ...settles }] : [])) }));
      return ok({ item });
    }
    const ask = /^POST \/api\/desk\/line\/([^/]+)\/(answer|dismiss|now)$/.exec(route);
    if (ask) return this.taking(() => this.answerLine(person, ask[1]!, ask[2]!, (body as { text?: string } | undefined)?.text ?? ""));
    const own = /^\/api\/desk\/sessions\/([^/]+)\/(line|interrupt|resume|asked\/dismiss)$/.exec(pathname);
    if (own) return this.ofSession(person, method, decodeURIComponent(own[1]!), own[2]!, body);
    const dialog = /^\/api\/desk\/sessions\/([^/]+)\/questions\/([^/]+)$/.exec(pathname);
    if (dialog) return this.dialog(person, method, dialog[1]!, dialog[2]!);
    const talk = /^GET \/api\/desk\/sessions\/([^/]+)\/conversation$/.exec(route);
    if (talk) return this.talk(person, decodeURIComponent(talk[1]!), searchParams);
    if (route === "GET /api/desk/sessions") return ok(mine.sessions);
    if (route === "GET /api/desk/floor") return ok(this.floor(mine));
    if (route === "GET /api/agents") return ok({ agents: mine.agents });
    if (route === "GET /api/desk/appearance") return ok({ appearance: this.appearance });
    if (pathname.startsWith("/api/desk/voices")) return this.voiced(method, pathname.slice("/api/desk/voices".length), body);
    if (route === "GET /api/desk/needs-you") return ok({ items: mine.items });
    if (route === "POST /api/desk/needs/decide") return this.decide(person, body as { at: DecideRef; choice: string });
    const [, of, at, what] = /^\/api\/desk\/(dm|conversations)\/([^/]+)(?:\/(\w+))?$/.exec(pathname) ?? [];
    const agent = decodeURIComponent(at ?? "");
    if (of === "dm") {
      const boss = mine.bosses.find((b) => b.agent === agent);
      if (!(mine.agents.find((a) => a.id === agent)?.takesPhoneMessages ?? boss)) return refused(404, "There is no such boss on this Desk.");
      if (route.startsWith("POST") && what === "say") return this.say(person, agent, body as { id: string; text: string });
      if (route.startsWith("POST") && what === "stop") {
        this.change(person, ({ bosses }) => ({ bosses: bosses.map((b) => (b === boss ? { ...b, state: "idle" } : b)) }));
        return ok({ stopped: boss?.state === "working" });
      }
    }
    if (of === "conversations") {
      if (!this.hasAgent(person, agent)) return refused(404, `no agent named "${agent}"`);
      if (method === "GET" && !what) return this.page(person, agent, searchParams);
      if (method === "GET" && what === "threads") return ok({ threads: this.threads[agent] ?? [] });
      if (method === "PUT" && what === "read") return { status: 204 };
    }
    return refused(403, "This phone can't do that.", "phone_not_allowed");
  }
}
