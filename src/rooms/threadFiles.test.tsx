import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attachment, ChatMessage } from "../chat/types";
import type { BossUpdates } from "../hub/types";

// A thread of a boss's DM and one of its work channels take files as its
// DM does (📎, a paste, a drop, with the same chips, limits and problems),
// sent to their own conversation; and show its working notes as your
// setting for its DM says, as it changes.

const uploads = vi.hoisted(() => ({ fail: null as Error | null, sent: [] as string[][] }));
vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  uploadFile: async (hub: { id: string }, agent: string, channel: string, file: File): Promise<Attachment> => {
    if (uploads.fail) throw uploads.fail;
    uploads.sent.push([hub.id, agent, channel, file.name]);
    return { artifact_id: `art_${file.name}`, media_type: file.type, filename: file.name, size: file.size };
  },
}));
const net = vi.hoisted(() => ({ notes: "important", fetch: vi.fn() }));
vi.mock("../hub/net", async (original) => ({
  ...(await original<typeof import("../hub/net")>()),
  pairedHub: () => net,
}));
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: (...a: unknown[]) => invoke(...a),
}));
vi.mock("@workforce/rich", () => ({
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
  RichMarkdown: ({ text }: { text: string }) => text,
}));

const { useChat } = await import("../chat/store");
const { emptyConversation } = await import("../chat/conversation");
const { threadKey } = await import("../chat/thread");
const { FEATURES } = await import("../chat/types");
const { MAX_FILE_BYTES } = await import("../attachments/upload");
const { DropRouter, setNativeDrops, ZONE_ATTR } = await import("../drop/route");
const { readBossUpdates, useBossStates, useBossUpdatesOf } = await import("./bossState");
const { DmThreadPanel } = await import("./DmThread");
const { WorkSplit } = await import("./WorkChannels");
const { DirectMessage } = await import("./Rooms");
const { useUi } = await import("../shell/ui");
const { useDesk } = await import("../hub/store");

Element.prototype.scrollIntoView = () => {};

const BASE = "dw/allan";
const agent = { hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };
const OPTIONS = ["needs_you_off", "stopped", "working_notes", "very_quiet", "channels"];
const updates = (notes: string): BossUpdates => ({
  settings: { working_notes: notes, channels: "on" },
  preset: null,
  options: OPTIONS,
  nextRoundup: null,
  held: { roundup: 0, kept: 0, needsYou: 0 },
  quietNow: false,
  store: "config",
});
const json = (body: unknown) => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => body });

const row = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: "assistant",
  content: "",
  at: "2026-12-20T10:00:00Z",
  status: "complete",
  tools: [],
  ...over,
});
const read = (messages: ChatMessage[]) => ({ state: "ready" as const, messages, more: false, earlier: "idle" as const, loadedAt: "2026-12-20T10:00:00Z" });
const live = () => ({
  ...emptyConversation(),
  connected: true,
  endsOwn: true,
  features: new Set([FEATURES.stream, FEATURES.clientIds, FEATURES.dmThreads, FEATURES.workChannels]),
  messages: [],
});

const ROWS = [
  row("u1", { role: "user", content: "Keep the export moving." }),
  row("w1", { content: "Checked the queue.", note: true, weight: "routine" }),
  row("p1", { content: "The export is merged.", delivery: "update", told: true, turn: "c:4" }),
  row("w2", { content: "Told them the export is merged.", note: true, turn: "c:4", weight: "routine" }),
  row("n1", { content: "The push failed.", delivery: "notice", notice: "failed", weight: "important" }),
  row("w3", { content: "Started ticket 4.", note: true, weight: "important" }),
];

const send = vi.fn((_key: string, _text: string, _opts?: { attachments?: Attachment[] }) => true);
const enqueue = vi.fn();

/** Each place a boss's thread shows, opened on hub `local` or a paired one:
 *  what it's called where files are dropped, and its reply box. */
const PLACES = [
  {
    name: "a thread of its DM",
    to: "the thread",
    box: "Reply in thread to Allan",
    key: threadKey(BASE, "k4"),
    channel: "desk:thread:k4",
    open: (hub: { id: string; local: boolean }, rows: ChatMessage[]) => {
      useChat.setState({ histories: { [BASE]: read([row("k4", { role: "user", content: "Fix the export." })]), [threadKey(BASE, "k4")]: read(rows) } });
      return render(<DmThreadPanel agent={agent} hub={{ ...hub, label: "Driftwerk", url: "https://dw", revision: "t" }} parent="k4" />);
    },
  },
  {
    name: "one of its work channels",
    to: "#Billing export",
    box: "Message #Billing export",
    key: threadKey(BASE, "row-1"),
    channel: "desk:thread:row-1",
    open: (_hub: { id: string; local: boolean }, rows: ChatMessage[]) => {
      useUi.getState().setChannel(BASE, "row-1");
      useChat.setState({
        channels: { [BASE]: [channel] },
        conversations: { [BASE]: live(), [threadKey(BASE, "row-1")]: live() },
        histories: { [BASE]: read([]), [threadKey(BASE, "row-1")]: read(rows) },
      });
      return render(<WorkSplit base={BASE} main={<p>main</p>} />);
    },
  },
] as const;

const channel = {
  conversation: "c-1",
  item: "i-1",
  helps: null,
  name: null,
  handle: "w1",
  anchor: "row-1",
  title: "Billing export",
  ticket: null,
  pr: null,
  state: "open" as const,
  paused: null,
  pausedSaid: null,
  resumable: null,
  running: false,
  queued: false,
  sessions: [],
  replies: 1,
  lastAt: null,
  needs: 0,
  doneEvidence: null,
  ticketTitle: null,
  openedAt: null,
  archivesAt: null,
  slack: null,
  read: null,
  unread: null,
};

const HUBS = [
  { id: "dw", local: false, label: "a paired hub" },
  { id: "dw", local: true, label: "this computer" },
] as const;

beforeEach(() => {
  uploads.fail = null;
  uploads.sent.length = 0;
  net.notes = "important";
  net.fetch.mockReset();
  net.fetch.mockImplementation(async (_method: string, path: string) =>
    json(path.includes("/updates") ? updates(net.notes) : path.includes("/state") || path.includes("/work") ? { runtime: "conversation", conversations: [] } : {}),
  );
  send.mockClear();
  enqueue.mockClear();
  setNativeDrops(false);
  useDesk.setState({ view: "rooms", activeRoom: null, inbox: false, hub: null });
  useUi.setState({ channels: {}, workDoneOpen: {}, dmThreads: {} });
  useBossStates.setState({ [BASE]: { runtime: "conversation", conversations: [] } }, true);
  useBossUpdatesOf.setState({}, true);
  useChat.setState({
    roster: [agent],
    activeAgent: BASE,
    conversations: {},
    queues: {},
    watchDm: () => undefined,
    release: () => undefined,
    loadChannels: async () => undefined,
    send,
    enqueue,
  });
});
afterEach(() => {
  cleanup();
  setNativeDrops(false);
});

const pick = (...files: File[]) => fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files } });
const chips = () => [...document.querySelectorAll(".pending-file .att-name")].map((n) => n.textContent);
const problem = () => document.querySelector(".pending-problem")?.textContent ?? null;
const shownIds = () => [...document.querySelectorAll("[data-message-id]")].map((m) => m.getAttribute("data-message-id")).filter((id) => ROWS.some((r) => r.id === id));
const runs = () => [...document.querySelectorAll(".dm-notes-hidden")].map((r) => r.textContent);
const notesRead = () => waitFor(() => expect(useBossUpdatesOf.getState()[BASE]).toBeTruthy());

describe.each(PLACES)("$name", (place) => {
  describe.each(HUBS)("on $label", (hub) => {
    beforeEach(() => useChat.setState({ hubs: [{ ...hub, label: "Driftwerk", url: "https://dw", revision: "t" }] }));

    it("sends the files picked with 📎 to its own conversation, uploaded to its channel", async () => {
      place.open(hub, []);
      useChat.setState((s) => ({ conversations: { ...s.conversations, [place.key]: live() } }));
      pick(new File(["a"], "plan.pdf", { type: "application/pdf" }));
      expect(chips()).toEqual(["plan.pdf"]);
      const box = screen.getByRole("textbox", { name: place.box });
      fireEvent.change(box, { target: { value: "Here's the plan." } });
      fireEvent.keyDown(box, { key: "Enter" });
      await waitFor(() => expect(send).toHaveBeenCalled());
      expect(uploads.sent).toEqual([["dw", "allan", place.channel, "plan.pdf"]]);
      expect(send).toHaveBeenCalledWith(place.key, "Here's the plan.", { attachments: [expect.objectContaining({ artifact_id: "art_plan.pdf" })] });
      await waitFor(() => expect(chips()).toEqual([]));
      expect((box as HTMLTextAreaElement).value).toBe("");
    });

    it("sends files alone, and queues them while its turn runs", async () => {
      place.open(hub, []);
      useChat.setState((s) => ({ conversations: { ...s.conversations, [place.key]: { ...live(), working: { since: Date.now(), at: Date.now(), phase: "working" as const, step: "Thinking" } } } }));
      pick(new File(["a"], "shot.png", { type: "image/png" }));
      fireEvent.click(screen.getByRole("button", { name: "Queue" }));
      await waitFor(() => expect(enqueue).toHaveBeenCalledWith(place.key, "", [expect.objectContaining({ filename: "shot.png" })]));
      expect(send).not.toHaveBeenCalled();
    });

    it("says what kept a file, keeping what was typed and picked", async () => {
      place.open(hub, []);
      useChat.setState((s) => ({ conversations: { ...s.conversations, [place.key]: live() } }));
      pick(new File([""], "empty.txt"), new File(["a"], "notes.txt"));
      expect(problem()).toBe("empty.txt is empty.");
      expect(chips()).toEqual(["notes.txt"]);
      uploads.fail = new Error("a file may be at most 50 MB");
      const box = screen.getByRole("textbox", { name: place.box });
      fireEvent.change(box, { target: { value: "notes" } });
      fireEvent.keyDown(box, { key: "Enter" });
      await waitFor(() => expect(problem()).toBe("notes.txt is too big to send: a file can be at most 50 MB."));
      expect(chips()).toEqual(["notes.txt"]);
      expect((box as HTMLTextAreaElement).value).toBe("notes");
      expect(send).not.toHaveBeenCalled();
      const huge = new File(["a"], "huge.mov");
      Object.defineProperty(huge, "size", { value: MAX_FILE_BYTES + 1 });
      pick(huge);
      expect(problem()).toContain("huge.mov is");
    });

    it("takes the files pasted into its box, leaving a paste of text to the box", () => {
      place.open(hub, []);
      const box = screen.getByRole("textbox", { name: place.box });
      fireEvent.paste(box, { clipboardData: { types: ["text/plain"], files: [new File(["a"], "copied.png")] } });
      expect(chips()).toEqual([]);
      fireEvent.paste(box, { clipboardData: { types: ["Files"], files: [new File(["a"], "shot.png", { type: "image/png" })] } });
      expect(chips()).toEqual(["shot.png"]);
    });

    it("takes files dropped anywhere on it, its channel's header too, with the overlay while they're over it", () => {
      place.open(hub, []);
      const over = document.querySelector(".channel-head") ?? document.querySelector(".thread-body")!;
      const dataTransfer = { types: ["Files"], files: [new File(["b"], "notes.txt")], dropEffect: "none" };
      fireEvent.dragEnter(over, { dataTransfer });
      expect(screen.getByText(`Drop to send to ${place.to}`)).toBeTruthy();
      fireEvent.drop(over, { dataTransfer });
      expect(screen.queryByText(`Drop to send to ${place.to}`)).toBeNull();
      expect(chips()).toEqual(["notes.txt"]);
    });

    it("takes files dropped on it from the system, in the app", async () => {
      setNativeDrops(true);
      invoke.mockImplementation(async (cmd: string, args: { paths?: string[] }) => {
        if (cmd === "dropped_files") return args.paths!.map((path) => ({ path, name: path.split("/").pop()!, size: 4, folder: false }));
        if (cmd === "dropped_file_read") return new TextEncoder().encode("data").buffer;
      });
      place.open(hub, []);
      const zone = (document.querySelector(".channel-head") ?? document.querySelector(".thread-body")!).closest(`[${ZONE_ATTR}]`)!.getAttribute(ZONE_ATTR);
      const r = new DropRouter(() => zone);
      act(() => r.handle({ type: "enter", paths: ["/Users/me/notes.txt"], position: { x: 1, y: 1 } }));
      expect(screen.getByText(`Drop to send to ${place.to}`)).toBeTruthy();
      act(() => r.handle({ type: "drop", paths: ["/Users/me/notes.txt"], position: { x: 1, y: 1 } }));
      await waitFor(() => expect(chips()).toEqual(["notes.txt"]));
    });

    it("shows its working notes as your setting for its DM says, folded under what they told you, its notices compact, and as the setting changes", async () => {
      place.open(hub, ROWS);
      await notesRead();
      await waitFor(() => expect(runs()).toEqual(["1 working note · Show it"]));
      expect(shownIds()).toEqual(["u1", "p1", "w2", "n1", "w3"]);
      expect(document.querySelector('article[data-message-id="w2"] details.msg-note-fold')).not.toBeNull();
      expect(document.querySelector('.dm-notice[data-message-id="n1"]')).not.toBeNull();
      act(() => readBossUpdates.known(BASE, updates("all")));
      expect(runs()).toEqual([]);
      expect(shownIds()).toEqual(ROWS.map((r) => r.id));
      act(() => readBossUpdates.known(BASE, updates("off")));
      expect(runs()).toEqual(["1 working note · Show it", "2 working notes · Show them"]);
      expect(shownIds()).toEqual(["u1", "p1", "w2"]);
      expect(document.querySelector('article[data-message-id="w2"] details.msg-note-fold')).not.toBeNull();
    });
  });
});

describe("a thread on a notice of its DM", () => {
  it("shows the notice it is on as its DM does, one compact row", () => {
    useChat.setState({
      hubs: [{ id: "dw", local: false, label: "Driftwerk", url: "https://dw", revision: "t" }],
      histories: { [BASE]: read([row("k5", { content: "The push failed.", delivery: "notice", notice: "failed" })]), [threadKey(BASE, "k5")]: read([]) },
    });
    render(<DmThreadPanel agent={agent} hub={{ id: "dw", local: false, label: "Driftwerk", url: "https://dw", revision: "t" }} parent="k5" />);
    expect(document.querySelector('.thread-first .dm-notice[data-message-id="k5"]')).not.toBeNull();
  });
});

describe("its DM", () => {
  it("takes the files pasted into its box as a thread's does", () => {
    useChat.setState({ hubs: [{ id: "dw", local: false, label: "Driftwerk", url: "https://dw", revision: "t" }], conversations: { [BASE]: live() }, histories: { [BASE]: read([]) } });
    render(<DirectMessage agent={BASE} />);
    const box = screen.getByPlaceholderText("Message Allan");
    fireEvent.paste(box, { clipboardData: { types: ["text/plain"], files: [new File(["a"], "copied.png")] } });
    expect(chips()).toEqual([]);
    fireEvent.paste(box, { clipboardData: { types: ["Files"], files: [new File(["a"], "shot.png", { type: "image/png" })] } });
    expect(chips()).toEqual(["shot.png"]);
  });
});
