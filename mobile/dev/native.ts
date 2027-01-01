import type { Attached, AttachFrom, Chosen, Computer, ConnectingStep, FetchOver, MissingModel, Pairing, Speech, SpeechModels, TalkAsk, TalkListening, TalkRefusal, TalkTimes, TalkView, Workspace, Workspaces } from "../src/native";
import { leftIn, type Outbox, type Outgoing } from "../src/outbox";
import { silence } from "./voices";

// The app's native side, stood in for: the same commands, answered by
// computers held in the page. The dev page and the tests run the app on it.

/** What a computer answers a request with. */
export interface Reply {
  status: number;
  body?: unknown;
  /** The web page it answers with in place of a `body`. */
  page?: string;
  /** The sound it answers with in place of one. */
  sound?: Uint8Array;
}

/** A file as a place gives it: a picture as a `data:` address, else words. */
export type StubFile = { type: string; data: string };

/** What a place says down a socket the page opened. */
export type Say = (frame: unknown) => void;

/** A computer's hub, as one phone paired with it is answered. */
export interface StubHub {
  fetch: (method: string, path: string, body: unknown) => Reply | Promise<Reply>;
  /** Whether `agent` is one of its own: it has no files of any other. */
  hasAgent: (agent: string) => boolean;
  /** Takes a file for `agent`: what it answers, or that its answer is lost. */
  upload?: (agent: string, file: Attached) => Reply | "lost" | Promise<Reply | "lost">;
  /** Lets go of the files it was given as `ids`, on no message. */
  takeBack?: (ids: string[]) => void;
  /** The file it has of that id. */
  file?: (artifact: string) => StubFile | null;
  /** Whether it has no socket at `path`. */
  lacks?: (path: string) => boolean;
  /** A socket opened; what to do when it closes, and with what the page
   *  says down it. */
  socket: (path: string, say: Say) => (() => void) | { closes: () => void; hears: (frame: unknown) => void };
}

const NO_AGENT: Reply = { status: 404, body: { error: "no such agent" } };

const HERE = [
  { id: "af_heart", name: "Heart", description: "Warm American woman" },
  { id: "am_michael", name: "Michael", description: "American man" },
  { id: "bf_emma", name: "Emma", description: "British woman" },
];

type Args = Record<string, unknown>;
type Raw = { id: number };

const frame = ({ status, body, page, sound }: Reply): ArrayBuffer =>
  sound ? framed({ status, contentType: "audio/wav" }, sound) : framed({ status, contentType: page ? "text/html" : body === undefined ? null : "application/json" }, new TextEncoder().encode(page ?? (body === undefined ? "" : JSON.stringify(body))));

const framed = (meta: { status: number; contentType: string | null }, rest: Uint8Array): ArrayBuffer => {
  const head = new TextEncoder().encode(JSON.stringify(meta));
  const out = new Uint8Array(4 + head.length + rest.length);
  new DataView(out.buffer).setUint32(0, head.length);
  out.set(head, 4);
  out.set(rest, 4 + head.length);
  return out.buffer;
};

const parsed = (bytes: unknown): unknown => {
  const text = ArrayBuffer.isView(bytes) ? new TextDecoder().decode(bytes) : "";
  return text ? (JSON.parse(text) as unknown) : undefined;
};

export class StubNative {
  readonly hubs = new Map<string, StubHub>();
  readonly saved = new Map<string, string>();
  readonly opened: string[] = [];
  /** The workspaces it was made to ask where they stand. */
  readonly checked: string[] = [];
  readonly asked: { computer: string; method: string; path: string; body: unknown }[] = [];
  /** What scanning a code comes to, step by step. */
  pairing: Pairing[] = [];
  computers: Computer[] = [];
  /** What asking a workspace to let the phone in comes to, step by step. */
  connecting: ConnectingStep[] = [];
  workspaces: Workspaces = { hubs: [], joining: null, untold: [] };
  /** Whether it is kept from those of its workspaces alone. */
  workspacesLocked = false;
  speech: Speech = { sets: [], network: "free", onDisk: 0, inUse: false };
  /** The sets it was asked to fetch, and over what. */
  readonly fetched: [string, FetchOver][] = [];
  /** Whether what is asked to be removed can't be. */
  keepsModels = false;
  /** The addresses of the workspaces it asked, and those let go that can't be
   *  told. */
  readonly joined: string[] = [];
  readonly deaf = new Set<string>();
  /** The places nothing reaches, though nobody has noticed yet. */
  readonly unreached = new Set<string>();
  /** A name it can't show. */
  unusable = "";
  /** Whether the iPhone keeps the app from its keys. */
  locked = false;
  /** What the phone called itself as it last connected something. */
  phone = "";
  settingsOpened = 0;
  /** What the person chooses to attach next, from wherever. */
  choosing: Chosen = { type: "attached", files: [], refused: [] };
  /** What choosing waits for. */
  opensPicker: Promise<void> = Promise.resolve();
  readonly choseFrom: AttachFrom[] = [];
  /** Whether a picture or a file was copied. */
  hasCopied = false;
  /** The files the person attached, by `<place>/<id>`. */
  readonly attached = new Map<string, Attached>();
  /** The names of the files shown in the iPhone's own viewer. */
  readonly viewed: string[] = [];
  /** The files that were asked for, to show or to open, and whose they are. */
  readonly filesAsked: { agent: string; artifact: string }[] = [];
  /** What a file of a conversation waits for on its way. */
  opensFile: Promise<void> = Promise.resolve();
  private opening: string | null = null;
  private stopsOpening = (): void => undefined;
  /** What the iPhone's own parts were last told to be. */
  style = "system";
  /** The spoken conversation, or the last; its agent's part of the outbox is
   *  its own until the page has taken it back. */
  talk: TalkView | null = null;
  private talkIsOut = false;
  /** Which of its messages were typed, rather than said aloud. */
  private readonly talkTyped = new Set<string>();
  /** The spoken conversation is ending, and takes nothing more. */
  talkCloses = false;
  /** What was kept of a place can't be read. */
  hidesSaved = false;
  missing: MissingModel[] = [];
  /** What a spoken conversation waits for before it begins. */
  opensTalk: Promise<void> = Promise.resolve();
  /** Why the next spoken conversation can't begin, by its code. */
  refuses: TalkRefusal["code"] | null = null;
  /** What one that was ended waits for before it is over. */
  closesTalk: Promise<void> = Promise.resolve();
  times: TalkTimes[] = [];
  /** The voices it was asked to have heard: those it has itself by their
   *  name alone. */
  readonly sampled: string[] = [];
  /** What a sample waits for. */
  opensSample: Promise<void> = Promise.resolve();
  /** The computer that was asked for to speak in the last conversation. */
  speaker: string | undefined;
  /** What the page asked of it, in order. */
  readonly talkAsked: string[] = [];
  /** How many spoken conversations the page asked for. */
  talksStarted = 0;
  /** How many of the next times it is asked for something get lost. */
  losesAsks = 0;
  /** What it was asked for each time, with what it was asked for before. */
  readonly talkHears: { at: number; what: string }[][] = [];
  /** What the last end said wasn’t answered yet. */
  talkEndsWith: { at: number; what: string }[] = [];
  /** The last that was done of what a page asked for. */
  private heardOf = { page: "", at: 0 };
  private readonly callbacks = new Map<number, (said: unknown) => void>();
  private readonly sockets = new Map<number, { place: string; hears?: (frame: unknown) => void; end: (code: number) => void }>();
  private follower: ((said: unknown) => void) | null = null;
  private workspacesFollower: ((said: unknown) => void) | null = null;
  private talkFollower: ((said: unknown) => void) | null = null;
  private speechFollower: ((said: unknown) => void) | null = null;
  private next = 1;

  install(): this {
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: (f: (said: unknown) => void) => {
          const id = this.next++;
          this.callbacks.set(id, f);
          return id;
        },
        unregisterCallback: (id: number) => this.callbacks.delete(id),
        invoke: (cmd: string, args: unknown, options?: { headers?: Record<string, string> }) => this.invoke(cmd, args, options?.headers ?? {}),
      },
    });
    return this;
  }

  /** Changes a computer, as its link or the person would. */
  set(id: string, change: Partial<Computer>): void {
    this.computers = this.computers.map((c) => (c.id === id ? { ...c, ...change } : c));
    if (change.link && change.link !== "online") {
      this.cut(id);
    }
    this.tell();
  }

  /** Breaks the connections open to `id`, as the network would. */
  cut(id: string): void {
    [...this.sockets.values()].filter((s) => s.place === id).forEach((s) => s.end(1006));
  }

  /** `id` removed this phone: what the native side does before the page is
   *  told. */
  removedBy(id: string): void {
    const outbox = JSON.parse(this.saved.get(`${id}/outbox`) ?? "[]") as Outbox;
    this.erase(id);
    this.set(id, { link: "removed", ...leftIn(outbox) });
  }

  add(computer: Computer, hub: StubHub): void {
    this.hubs.set(computer.id, hub);
    this.computers = [...this.computers.filter((c) => c.id !== computer.id), computer];
    this.tell();
  }

  private tell(): void {
    this.follower?.(this.locked ? null : this.computers);
    this.workspacesFollower?.(this.locked || this.workspacesLocked ? null : this.workspaces);
  }

  setWorkspaces(change: Partial<Workspaces>): void {
    this.workspaces = { ...this.workspaces, ...change };
    this.tell();
  }

  /** Changes what is told of the speech models, and of the set to talk with. */
  setSpeech(change: Partial<Speech>, talk: Partial<SpeechModels> = {}): void {
    const speech = { ...this.speech, ...change };
    this.speech = { ...speech, sets: speech.sets.map((s) => ({ ...s, ...talk })) };
    this.speechFollower?.(this.speech);
  }

  setWorkspace(id: string, change: Partial<Workspace>): void {
    this.setWorkspaces({ hubs: this.workspaces.hubs.map((w) => (w.id === id ? { ...w, ...change } : w)) });
  }

  /** The spoken conversation goes on, or ends. */
  talks(change: Partial<TalkView>): void {
    const now = { ...this.talk!, ...change };
    this.talk = now.phase === "ended" ? { ...now, messages: now.messages.map((m) => this.givenBack(m)) } : now;
    const key = `${this.talk.place}/outbox`;
    this.saved.set(key, this.withTalk(key, this.saved.get(key) ?? "[]"));
    this.talkFollower?.(this.talk);
  }

  /** Nothing said aloud goes out by itself once the conversation is over. */
  private givenBack(m: Outgoing): Outgoing {
    const isOnItsWay = m.state === "waiting" || m.state === "sending" || m.state === "held";
    return isOnItsWay && !this.talkTyped.has(m.id) ? { ...m, state: m.tried ? "unsure" : "refused" } : m;
  }

  /** The outbox `value`, but for what isn't the page's to write. */
  private withTalk(key: string, value: string): string {
    const { talk } = this;
    if (!talk || !this.talkIsOut || key !== `${talk.place}/outbox`) return value;
    const others = (JSON.parse(value) as Outbox).filter((m) => m.agent !== talk.agent);
    return JSON.stringify([...others, ...talk.messages]);
  }

  /** The person let `id` go, whom they may be talking with. */
  private endsTalkAt(id: string): void {
    if (this.talk?.place !== id || this.talk.phase === "ended") return;
    this.talkIsOut = false;
    this.saved.delete(`${id}/outbox`);
    const over = { microphone: "off", why: "removed", messages: [] } as const;
    this.talkFollower?.({ ...this.talk, ...over });
    this.talk = { ...this.talk, ...over, phase: "ended" };
    this.talkFollower?.(this.talk);
  }

  private async begins(place: string, agent: string, messages: Outbox, listens: TalkListening): Promise<void> {
    await this.opensTalk;
    const refuses = (code: TalkRefusal["code"], words: string): TalkRefusal => ({ code, words, missing: this.missing });
    if (this.missing.length > 0) {
      this.setSpeech({}, { step: { type: "missing" } });
      throw refuses("missing", "The voices aren’t on this phone yet.");
    }
    if (this.refuses) throw refuses(this.refuses, "It can’t begin.");
    if (this.talk && this.talk.phase !== "ended") throw refuses("another", "Another conversation is going on.");
    this.talkIsOut = true;
    this.talkCloses = false;
    messages.forEach((m) => this.talkTyped.add(m.id));
    this.talk = {
      place,
      agent,
      phase: "starting",
      microphone: "off",
      listens,
      isHeld: false,
      connection: "there",
      hears: false,
      interrupts: "byVoice",
      heard: null,
      saying: null,
      doing: null,
      asks: [],
      notice: null,
      why: null,
      lacks: null,
      needsTap: false,
      messages,
    };
    this.talks({});
  }

  private talkGoesOn(): void {
    if (!this.talk || this.talk.phase === "ended" || this.talkCloses) throw "No conversation is going on.";
  }

  private async closes(): Promise<void> {
    if (!this.talk || this.talk.phase === "ended" || this.talkCloses) return;
    this.talkCloses = true;
    this.talks({ microphone: "off", isHeld: false, needsTap: false, why: "asked" });
    await this.closesTalk;
    this.talks({ phase: "ended" });
  }

  /** What the person does to a conversation that goes on. */
  private does(cmd: string, change: Partial<TalkView>): void {
    this.talkGoesOn();
    this.talkAsked.push(cmd);
    this.talks(change);
  }

  /** Does what `page` asks of how the person is heard, each once. */
  private hears(page: string, asks: (TalkAsk & { at: number })[]): void {
    this.talkGoesOn();
    this.talkHears.push(asks);
    if (this.heardOf.page !== page) this.heardOf = { page, at: 0 };
    const isNew = asks.filter((a) => a.at > this.heardOf.at);
    this.heardOf.at = Math.max(this.heardOf.at, ...asks.map((a) => a.at));
    isNew.forEach((ask) => {
      if (ask.what === "mute") this.does(`talk_mute ${ask.on}`, { microphone: ask.on ? "muted" : "on" });
      else if (ask.what === "hold") this.does(`talk_hold ${ask.on}${ask.drops ? " drops" : ""}`, { isHeld: ask.on });
      else this.does(`talk_listen ${ask.how}`, { listens: ask.how, isHeld: false });
    });
  }

  private typed(message: Outgoing): void {
    this.talkGoesOn();
    this.talkTyped.add(message.id);
    this.talks({ messages: [...this.talk!.messages.filter((m) => m.id !== message.id), message] });
  }

  private connects(address: string): void {
    this.joined.push(address);
    this.connecting.forEach((step) => this.setWorkspaces({ joining: { hub: null, address, name: null, step } }));
  }

  private disconnects(id: string): void {
    const { hubs } = this.workspaces;
    const gone = hubs.find((w) => w.id === id)!;
    this.erase(id);
    this.cut(id);
    this.setWorkspaces({ hubs: hubs.filter((w) => w !== gone), untold: [...this.workspaces.untold, ...(this.deaf.has(id) ? [{ name: gone.name, address: gone.address }] : [])] });
    this.endsTalkAt(id);
  }

  private erase(id: string): void {
    [this.saved, this.attached].forEach((all) => [...all.keys()].filter((k) => k.startsWith(`${id}/`)).forEach((k) => all.delete(k)));
  }

  private async picks(place: string, from: AttachFrom): Promise<Chosen> {
    this.choseFrom.push(from);
    await this.opensPicker;
    const { choosing } = this;
    if (choosing.type === "attached") choosing.files.forEach((f) => this.attached.set(`${place}/${f.id}`, f));
    return choosing;
  }

  private async uploads(place: string, agent: string, file: string): Promise<unknown> {
    const has = this.attached.get(`${place}/${file}`);
    if (!has) return { type: "gone" };
    const hub = this.online(place);
    const answer = hub.upload && !hub.hasAgent(agent) ? NO_AGENT : await hub.upload?.(agent, has);
    if (!answer) return { type: "tooOld" };
    const words = (answer !== "lost" && (answer.body as { error?: string } | undefined)?.error) || null;
    if (answer === "lost" || answer.status >= 500 || answer.status === 429) return { type: "later", answered: answer !== "lost", moved: false, words: answer !== "lost" && answer.status === 429 ? words : null };
    if (answer.status >= 400) return { type: "refused", status: answer.status, words };
    return { type: "done", file: answer.body };
  }

  private async gives(place: string, agent: string, artifact: string): Promise<ArrayBuffer> {
    const hub = this.online(place);
    const file = hub.hasAgent(agent) && hub.file?.(artifact);
    if (!file) return frame({ status: 404, body: { error: "not found" } });
    const bytes = file.data.startsWith("data:") ? Uint8Array.from(atob(file.data.split(",")[1]!), (c) => c.charCodeAt(0)) : new TextEncoder().encode(file.data);
    return framed({ status: 200, contentType: file.type }, bytes);
  }

  /** Sends to a page's Channel, in order. */
  private channel(events: unknown): (message: unknown) => void {
    const id = (events as Raw).id;
    let index = 0;
    return (message) => {
      const at = index++;
      setTimeout(() => this.callbacks.get(id)?.({ index: at, message }), 0);
    };
  }

  private online(id: string): StubHub {
    const hub = this.hubs.get(id);
    const isOnline = this.computers.some((c) => c.id === id && c.link === "online") || this.workspaces.hubs.some((w) => w.id === id && w.state === "connected");
    if (!hub || !isOnline || this.unreached.has(id)) throw "That isn’t connected.";
    return hub;
  }

  private open({ hub: place, path, events }: Args): number {
    const hub = this.online(place as string);
    if (hub.lacks?.(path as string)) throw "It has none.";
    const id = this.next++;
    const send = this.channel(events);
    send({ type: "open" });
    const opened = hub.socket(path as string, (said) => {
      const data = JSON.stringify(said);
      send({ type: "text", data, n: data.length });
    });
    const end = (code: number) => {
      if (!this.sockets.delete(id)) return;
      if (typeof opened === "function") opened();
      else opened.closes();
      send({ type: "close", code, reason: "", clean: code !== 1006 });
    };
    this.sockets.set(id, { place: place as string, ...(typeof opened === "function" ? {} : { hears: opened.hears }), end });
    return id;
  }

  private async invoke(cmd: string, raw: unknown, headers: Record<string, string>): Promise<unknown> {
    const args = (raw ?? {}) as Args;
    const id = args.id as string;
    const key = `${args.place as string}/${args.name as string}`;
    switch (cmd) {
      case "computers_follow":
        this.follower = this.channel(args.events);
        return this.tell();
      case "keys_open":
        this.locked = false;
        this.workspacesLocked = false;
        return this.tell();
      case "computer_rename":
        if (args.name === this.unusable) return false;
        this.set(id, { name: args.name as string });
        return true;
      case "computer_remove":
        this.erase(id);
        this.computers = this.computers.filter((c) => c.id !== id);
        this.tell();
        return this.endsTalkAt(id);
      case "open_settings":
        this.settingsOpened++;
        return;
      case "files_pick":
        return this.picks(args.place as string, args.from as AttachFrom);
      case "files_pasteable":
        return this.hasCopied;
      case "files_drop":
        return (args.files as string[]).forEach((f) => this.attached.delete(`${args.place as string}/${f}`));
      case "files_keep_only":
        return [...this.attached.keys()].filter((k) => k.startsWith(`${args.place as string}/`) && !(args.files as string[]).some((f) => k.endsWith(`/${f}`))).forEach((k) => this.attached.delete(k));
      case "file_upload":
        return this.uploads(args.place as string, args.agent as string, args.file as string);
      case "files_take_back":
        return this.online(args.place as string).takeBack?.(args.files as string[]);
      case "file_open":
        this.filesAsked.push({ agent: args.agent as string, artifact: args.artifact as string });
        if (!this.online(args.place as string).hasAgent(args.agent as string)) throw "It isn’t there.";
        this.opening = args.opening as string;
        await Promise.race([this.opensFile, new Promise<void>((stops) => (this.stopsOpening = stops))]);
        if (this.opening !== args.opening) return;
        this.viewed.push(args.name as string);
        return;
      case "file_open_stop":
        if (this.opening === args.opening) this.opening = null;
        return this.stopsOpening();
      case "file_show":
        this.viewed.push(args.name as string);
        return;
      case "file_read":
        this.filesAsked.push({ agent: args.agent as string, artifact: args.artifact as string });
        return this.gives(args.place as string, args.agent as string, args.artifact as string);
      case "computer_reconnect":
      case "pair_cancel":
        return;
      case "workspaces_follow":
        this.workspacesFollower = this.channel(args.events);
        return this.tell();
      case "workspace_connect":
        this.phone = args.name as string;
        return this.connects(args.address as string);
      case "workspace_connect_stop":
        return this.setWorkspaces({ joining: null });
      case "workspace_approve":
        this.opened.push(`${this.workspaces.joining!.address}/pair`);
        return;
      case "workspace_check":
        this.checked.push(id);
        return this.unreached.has(id) ? this.setWorkspace(id, { state: "unreachable" }) : this.setWorkspace(id, { state: "connected" });
      case "workspace_rename":
        if (args.name === this.unusable) return false;
        this.setWorkspace(id, { name: args.name as string });
        return true;
      case "workspace_disconnect":
        return this.disconnects(id);
      case "workspace_untold_seen":
        return this.setWorkspaces({ untold: this.workspaces.untold.filter((w) => w.address !== args.address) });
      case "models_follow":
        this.speechFollower = this.channel(args.events);
        return this.speechFollower(this.speech);
      case "models_fetch": {
        const over = args.over as FetchOver;
        const { network } = this.speech;
        this.fetched.push([args.set as string, over]);
        const waits = network === "none" ? "offline" : network !== "free" && network !== over && over !== "mobile" ? "costly" : null;
        return this.setSpeech({}, { over, step: waits ? { type: "waiting", why: waits } : { type: "fetching" } });
      }
      case "models_cancel":
        return this.setSpeech({}, { step: { type: "missing" }, here: 0, over: "free" });
      case "models_remove":
        if (this.speech.inUse) return false;
        if (this.keepsModels) throw new Error("the folder stays");
        this.setSpeech({ onDisk: 0 }, { step: { type: "missing" }, here: 0, parts: this.speech.sets[0]!.parts.map((p) => ({ ...p, here: false })) });
        return true;
      case "phone_name":
        return "iPhone 16 Pro";
      case "pair_scan": {
        this.phone = args.name as string;
        const say = this.channel(args.events);
        this.pairing.forEach(say);
        return;
      }
      case "style_set":
        this.style = args.style as string;
        return;
      case "open_link":
        this.opened.push(args.url as string);
        return;
      case "saved_read":
        if (this.hidesSaved) throw "It can’t be read.";
        return this.saved.get(key) ?? null;
      case "saved_write":
        if (this.computers.some((c) => c.id === args.place && c.link !== "removed") || this.workspaces.hubs.some((w) => w.id === args.place)) this.saved.set(key, this.withTalk(key, args.value as string));
        return;
      case "talk_follow":
        this.talkFollower = this.channel(args.events);
        return this.talkFollower(this.talk);
      case "talk_start":
        this.talksStarted++;
        this.speaker = args.speaker as string | undefined;
        return this.begins(args.place as string, args.agent as string, args.held as Outbox, (args.listens ?? "open") as TalkListening);
      case "talk_typed":
        return this.typed(args.message as Outgoing);
      case "talk_end":
        this.talkEndsWith = args.asks as { at: number; what: string }[];
        void this.closes();
        return;
      case "talk_carry_on":
        return this.does(cmd, { phase: "listening", microphone: "on", why: null, needsTap: false });
      case "talk_times":
        return this.times;
      case "talk_taken_back":
        this.talkIsOut = false;
        return;
      case "talk_asks":
        if (this.losesAsks > 0) {
          this.losesAsks--;
          return new Promise(() => undefined);
        }
        return this.hears(args.page as string, args.asks as (TalkAsk & { at: number })[]);
      case "talk_interrupt":
        return this.does(cmd, { phase: "listening", saying: null });
      case "voices_here":
        return HERE;
      case "voice_sample": {
        this.sampled.push(args.voice as string);
        const hub = this.online(args.computer as string);
        await this.opensSample;
        return frame(await hub.fetch("POST", "/api/desk/voices/sample", JSON.parse(args.voice as string)));
      }
      case "voice_sample_here":
        this.sampled.push(args.voice as string);
        await this.opensSample;
        return frame({ status: 200, sound: silence() });
      case "hub_fetch": {
        const [computer, method, path] = ["hub", "method", "path"].map((h) => decodeURIComponent(headers[`x-desk-${h}`]!)) as [string, string, string];
        const body = parsed(raw);
        const hub = this.online(computer);
        this.asked.push({ computer, method, path, body });
        return frame(await hub.fetch(method, path, body));
      }
      case "hub_socket_open":
        return this.open(args);
      case "socket_close":
        return this.sockets.get(args.id as number)?.end(1000);
      case "socket_send":
        return this.sockets.get(Number(headers["x-desk-socket"]))?.hears?.(parsed(raw));
      case "socket_ack":
        return;
      default:
        throw new Error(`the stub has no ${cmd}`);
    }
  }
}
