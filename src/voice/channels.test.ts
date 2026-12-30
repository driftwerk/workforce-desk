import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { WorkChannel } from "../chat/channels";
import { emptyConversation, type ConversationState } from "../chat/conversation";
import type { HubMessage } from "../chat/history";
import { useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { FEATURES, type Agent, type ChatMessage } from "../chat/types";
import { useDesk } from "../hub/store";
import { useSettings } from "../settings/store";
import { dmRow, type ListedThread } from "../threads/list";
import { parentOpenIn, useThreads } from "../threads/store";
import { listed } from "../threads/testing";
import { useUi } from "../shell/ui";
import { useVoiceChoices } from "./choices";
import { announcement, spokenIn, switchAsked, switchSaid } from "./channels";
import { QUIET, useMic } from "./mic";
import { useVoiceStore } from "./store";
import { announceElsewhere, bossTold, Turns } from "./useVoice";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-global-shortcut", () => ({ register: vi.fn(), unregister: vi.fn() }));

const allan: Agent = { hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };
const BASE = "dw/allan";

const channel = (anchor: string, title: string, over: Partial<WorkChannel> = {}): WorkChannel => ({
  conversation: `c-${anchor}`,
  item: `i-${anchor}`,
  helps: null,
  name: null,
  handle: anchor,
  anchor,
  title,
  ticket: null,
  pr: null,
  state: "open",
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
  ...over,
});

const BILLING = channel("row-1", "Billing export");
const RETRIES = channel("row-2", "Billing retries", { needs: 1 });
const RELEASE = channel("row-3", "Friday's release", { state: "done" });
const PLAIN = channel("row-5", "A plain thread", { item: null });
const CHANNELS = [BILLING, RETRIES, RELEASE, PLAIN];
const IN_BILLING = threadKey(BASE, "row-1");
/** Shows the thread on `anchor` of Allan's DM in the Threads view; null shows none. */
const viewing = (anchor: string | null) =>
  useThreads.setState({ open: true, selected: anchor === null ? null : { kind: "dm", hub: "dw", agent: "allan", parent: anchor } });
const shown = () => parentOpenIn(BASE)(useThreads.getState());

const live = (messages: ChatMessage[] = []): ConversationState => ({
  ...emptyConversation(),
  connected: true,
  endsOwn: true,
  features: new Set([FEATURES.dmThreads, FEATURES.workChannels]),
  messages,
});
const answer = (content: string): ChatMessage => ({ id: "a1", role: "assistant", content, status: "complete", at: "", tools: [], replyTo: "u1" });

const made: Turns[] = [];
const fresh = (): Turns => {
  const turns = new Turns();
  made.push(turns);
  return turns;
};
const said = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([c]) => c === "voice_speak")
    .map(([, a]) => (a as { text: string }).text);
const answers = (key: string, content: string) =>
  useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: live([answer(content)]) } }));
const settle = async () => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockClear();
  useMic.setState(QUIET);
  useVoiceChoices.setState({ agentVoices: {}, voiceSpeeds: {} });
  useSettings.setState({ voice: true, writtenReplies: [], voiceEngine: "cascade" });
  useVoiceStore.setState({ waiting: {}, speakingFor: null, thinking: false, talkingWith: null, status: { state: "listening", conversation: null } });
  useUi.setState({ dmThreads: {}, agentTabs: {}, settings: null });
  useDesk.setState({ view: "rooms", activeRoom: null });
  viewing("row-1");
  useChat.setState({
    roster: [allan],
    activeAgent: BASE,
    channels: { [BASE]: CHANNELS },
    conversations: { [BASE]: live(), [IN_BILLING]: live() },
    openDm: vi.fn(),
    watchDm: vi.fn(),
    send: vi.fn(() => true),
  });
});

afterEach(() => {
  made.splice(0).forEach((turns) => turns.stop());
  useThreads.setState({ dms: {} });
  vi.useRealTimers();
});

describe("where what's said to a boss aloud goes", () => {
  it("is the old work channel open in the Threads view, else main", () => {
    expect(spokenIn(BASE)).toBe(IN_BILLING);
    viewing("row-9");
    expect(spokenIn(BASE)).toBe(BASE);
    viewing("row-5");
    expect(spokenIn(BASE)).toBe(BASE);
    viewing(null);
    expect(spokenIn(BASE)).toBe(BASE);
    viewing("row-1");
    useThreads.setState({ open: false });
    expect(spokenIn(BASE)).toBe(IN_BILLING);
    useDesk.setState({ view: "dashboard" });
    expect(spokenIn(BASE)).toBe(BASE);
    useDesk.setState({ view: "rooms" });
    useChat.setState({ activeAgent: "dw/kestrel" });
    expect(spokenIn(BASE)).toBe(BASE);
  });

  it("speaks to the channel open, and reads out only its answers, waiting as the boss's", () => {
    fresh().heard({ agent: "Allan", text: "how's the export going?" });
    expect(useChat.getState().send).toHaveBeenCalledWith(IN_BILLING, "how's the export going?", expect.anything());
    expect(useVoiceStore.getState().waiting).toEqual({ [BASE]: true });
    answers(BASE, "Main's own news.");
    expect(said()).not.toContain("Main's own news.");
    answers(IN_BILLING, "Half the rows are out.");
    expect(said()).toContain("Half the rows are out.");
    expect(useVoiceStore.getState().waiting).toEqual({});
  });

  it("takes a boss's told words as the answer only from the conversation it was asked in", () => {
    fresh().heard({ agent: "Allan", text: "what's blocking the export?" });
    expect(bossTold(BASE, "m1", "Main's word.")).toBe(false);
    expect(bossTold(IN_BILLING, "m2", "The CSV writer.")).toBe(true);
    expect(said()).toContain("The CSV writer.");
    expect(said()).not.toContain("Main's word.");
  });
});

describe("the switch command", () => {
  it("finds a place by its whole title, the titles it starts, or all its words, and main", () => {
    expect(switchAsked("Switch to billing export.", CHANNELS)).toEqual({ to: { anchor: "row-1", title: "Billing export" } });
    expect(switchAsked("go to fridays release", CHANNELS)).toEqual({ to: { anchor: "row-3", title: "Friday's release" } });
    expect(switchAsked("okay take me to the release channel", CHANNELS)).toEqual({ to: { anchor: "row-3", title: "Friday's release" } });
    expect(switchAsked("back to main", CHANNELS)).toEqual({ to: { anchor: null, title: "Main" } });
    expect(switchAsked("Go back to the main chat, please", CHANNELS)).toEqual({ to: { anchor: null, title: "Main" } });
    expect(switchAsked("switch to billing", CHANNELS)).toEqual({
      among: [
        { anchor: "row-2", title: "Billing retries" },
        { anchor: "row-1", title: "Billing export" },
      ],
    });
  });

  it("is no switch for what names no place, a plain thread, or isn't one", () => {
    expect(switchAsked("switch to plan mode", CHANNELS)).toBeNull();
    expect(switchAsked("switch to a plain thread", CHANNELS)).toBeNull();
    expect(switchAsked("what's blocking billing export?", CHANNELS)).toBeNull();
    expect(switchAsked("switch to billing export", [])).toBeNull();
  });

  it("says where it went, or which it could be", () => {
    expect(switchSaid({ to: { anchor: "row-1", title: "Billing export" } })).toBe("Now in Billing export.");
    expect(switchSaid({ to: { anchor: null, title: "Main" } })).toBe("Back in main.");
    const among = (...titles: string[]) => ({ among: titles.map((title, i) => ({ anchor: `r${i}`, title })) });
    expect(switchSaid(among("A", "B"))).toBe("Which one: A or B?");
    expect(switchSaid(among("A", "B", "C"))).toBe("Which one: A, B or C?");
  });

  it("opens the place in the Threads view and says so, sending nothing to it", () => {
    viewing(null);
    const turns = fresh();
    turns.heard({ agent: "Allan", text: "switch to billing retries" });
    expect(shown()).toBe("row-2");
    turns.heard({ agent: "Allan", text: "back to main" });
    expect(shown()).toBeUndefined();
    turns.heard({ agent: "Allan", text: "switch to billing" });
    expect(shown()).toBeUndefined();
    expect(said()).toEqual(["Now in Billing retries.", "Back in main.", "Which one: Billing retries or Billing export?"]);
    expect(useChat.getState().send).not.toHaveBeenCalled();
  });

  it("passes what names no place on to the boss", () => {
    fresh().heard({ agent: "Allan", text: "switch to plan mode" });
    expect(useChat.getState().send).toHaveBeenCalledWith(IN_BILLING, "switch to plan mode", expect.anything());
  });

  it("is no command for an agent without work channels", () => {
    useChat.setState((s) => ({ conversations: { ...s.conversations, [BASE]: { ...live(), features: new Set([FEATURES.dmThreads]) } } }));
    fresh().heard({ agent: "Allan", text: "back to main" });
    expect(useChat.getState().send).toHaveBeenCalledWith(IN_BILLING, "back to main", expect.anything());
  });

  it("stops reading out the answer of the conversation it left", () => {
    const turns = fresh();
    turns.heard({ agent: "Allan", text: "how's the export going?" });
    turns.heard({ agent: "Allan", text: "back to main" });
    expect(useVoiceStore.getState().waiting).toEqual({});
    answers(IN_BILLING, "Half the rows are out.");
    expect(said()).not.toContain("Half the rows are out.");
  });
});

describe("what another of the boss's conversations says while you talk with it", () => {
  const told = (over: Partial<NonNullable<HubMessage["mark"]>> = {}): HubMessage => ({
    id: `m-${Math.random()}`,
    from: "agent",
    text: "Shall I retry the failed charges?",
    mark: { told: true, notify: true, ...over },
  });
  const inCall = () => {
    useMic.setState({ ...QUIET, talk: BASE });
    useVoiceStore.setState({ talkingWith: BASE });
  };

  it("names the conversation: its question with what needs you, a word that notifies by name alone, the rest nothing", () => {
    const retries = threadKey(BASE, "row-2");
    expect(announcement(BASE, retries, "question", told(), "Shall I retry the failed charges?")).toBe(
      "Billing retries needs you. Shall I retry the failed charges?",
    );
    expect(announcement(BASE, BASE, "update", told(), "Merged.")).toBe("Main has an update.");
    expect(announcement(BASE, threadKey(BASE, "row-9"), "update", told(), "Merged.")).toBe("One of your threads has an update.");
    expect(announcement(BASE, retries, "update", told({ notify: false }), "Merged.")).toBeNull();
    expect(announcement(BASE, retries, "update", { id: "n", from: "agent", text: "Looked.", mark: { note: true } }, "Looked.")).toBeNull();
  });

  describe("by the name its row in the list shows", () => {
    const lists = (...threads: ListedThread[]) =>
      useThreads.setState({ dms: { [BASE]: { hub: "dw", agent: "allan", threads, more: false, oldest: null, state: "ready", paged: true } } });
    const rowName = (t: ListedThread) => dmRow(t, { hub: "dw", agent: "allan", name: "Allan", main: false }, undefined).name;

    it("is its hub's summary, else the line its hub sent while nothing of it is loaded", () => {
      const summed = listed("row-7", { summary: "Invoice cleanup", line: "Please clean up the duplicate invoices from last month" });
      const lined = listed("row-8", { line: "Move the nightly export to the new storage bucket and check every report still reads from it afterwards" });
      lists(summed, lined);

      expect(announcement(BASE, threadKey(BASE, "row-7"), "update", told(), "Merged.")).toBe("Invoice cleanup has an update.");
      expect(rowName(lined)).not.toBe(lined.line);
      expect(announcement(BASE, threadKey(BASE, "row-8"), "update", told(), "Merged.")).toBe(`${rowName(lined).replace(/…$/, "")} has an update.`);
    });

    it("is a helper's name, as its row shows it, not its title", () => {
      const helper = channel("row-6", "Login test flakes", { item: null, helps: "row-6", name: "Fix the flaky login test" });
      useChat.setState((s) => ({
        channels: { [BASE]: [...CHANNELS, helper] },
        conversations: { ...s.conversations, [BASE]: { ...live(), features: new Set([FEATURES.dmThreads, FEATURES.workChannels, FEATURES.threadsAreHelpers]) } },
      }));
      lists(listed("row-6", {}));

      expect(announcement(BASE, threadKey(BASE, "row-6"), "update", told(), "Merged.")).toBe("Fix the flaky login test has an update.");
    });

    it("is a helper's name or a work channel's title where the list hasn't its thread", () => {
      const helper = channel("row-6", "Login test flakes", { item: null, helps: "row-6", name: "Fix the flaky login test", replies: 0 });
      const empty = channel("row-4", "Rotate the signing key", { replies: 0 });
      useChat.setState((s) => ({
        channels: { [BASE]: [...CHANNELS, helper, empty] },
        conversations: { ...s.conversations, [BASE]: { ...live(), features: new Set([FEATURES.dmThreads, FEATURES.workChannels, FEATURES.threadsAreHelpers]) } },
      }));

      expect(announcement(BASE, threadKey(BASE, "row-6"), "update", told(), "Merged.")).toBe("Fix the flaky login test has an update.");
      expect(announcement(BASE, threadKey(BASE, "row-4"), "update", told(), "Merged.")).toBe("Rotate the signing key has an update.");
    });

    it("is said without the mark where its row cuts it", () => {
      lists(listed("row-8", { name: "Move the nightly export to the new storage bucket and check every report" }));
      expect(announcement(BASE, threadKey(BASE, "row-8"), "update", told(), "Merged.")).toBe("Move the nightly export to the new storage has an update.");
    });

    it("is none for a listed thread that holds no words yet, or none but a cut's mark", () => {
      lists(listed("row-7", { name: "…" }));
      expect(announcement(BASE, threadKey(BASE, "row-7"), "update", told(), "Merged.")).toBe("One of your threads has an update.");
      lists(listed("row-9", {}));
      expect(announcement(BASE, threadKey(BASE, "row-9"), "update", told(), "Merged.")).toBe("One of your threads has an update.");
    });
  });

  it("is announced once, in place of its words, while you're in a call with the boss elsewhere", async () => {
    inCall();
    const retries = threadKey(BASE, "row-2");
    const asks = told();
    expect(announceElsewhere(allan, retries, "question", asks, "Shall I retry?")).toBe(true);
    expect(announceElsewhere(allan, retries, "question", asks, "Shall I retry?")).toBe(true);
    expect(announceElsewhere(allan, retries, "update", told({ notify: false }), "Routine.")).toBe(true);
    await settle();
    expect(said()).toEqual(["Billing retries needs you. Shall I retry?"]);
  });

  it("is left to be read as ever in the conversation you talk in, out of a call, or with another agent", () => {
    inCall();
    expect(announceElsewhere(allan, IN_BILLING, "update", told(), "Merged.")).toBe(false);
    useVoiceStore.setState({ talkingWith: "dw/bea" });
    expect(announceElsewhere(allan, BASE, "update", told(), "Merged.")).toBe(false);
    useMic.setState(QUIET);
    useVoiceStore.setState({ talkingWith: BASE });
    expect(announceElsewhere(allan, BASE, "update", told(), "Merged.")).toBe(false);
    inCall();
    useChat.setState((s) => ({ conversations: { ...s.conversations, [BASE]: { ...live(), features: new Set<string>() } } }));
    expect(announceElsewhere(allan, BASE, "update", told(), "Merged.")).toBe(false);
  });
});

describe("your spoken words moved from main to a work channel", () => {
  const movedRow = (id: string, content: string, conversation: string): ChatMessage => ({
    id,
    role: "user",
    content,
    status: "complete",
    at: "",
    tools: [],
    moved: conversation,
  });
  const history = (messages: ChatMessage[]) =>
    useChat.setState((s) => ({
      histories: { ...s.histories, [BASE]: { state: "ready", messages, more: false, earlier: "idle", loadedAt: "2026-12-19T10:00:00.000Z" } },
    }));

  beforeEach(() => {
    viewing(null);
    useChat.setState((s) => ({ conversations: { ...s.conversations, [threadKey(BASE, "row-2")]: live() } }));
    history([movedRow("old", "how are the retries?", "c-row-2")]);
  });

  it("says where they went, and reads out the answer there", () => {
    fresh().heard({ agent: "Allan", text: "how are the retries?" });
    expect(useChat.getState().send).toHaveBeenCalledWith(BASE, "how are the retries?", expect.anything());
    history([movedRow("old", "how are the retries?", "c-row-2"), movedRow("new", "how are the retries?", "c-row-2")]);
    expect(said()).toContain("Moved to Billing retries.");
    expect(useVoiceStore.getState().waiting).toEqual({ [BASE]: true });
    answers(threadKey(BASE, "row-2"), "Two of three went through.");
    expect(said()).toContain("Two of three went through.");
    expect(useVoiceStore.getState().waiting).toEqual({});
  });

  it("keeps waiting in main for words moved before, others', or to a channel not listed", () => {
    fresh().heard({ agent: "Allan", text: "how are the retries?" });
    history([
      movedRow("old", "how are the retries?", "c-row-2"),
      movedRow("other", "something else", "c-row-2"),
      movedRow("gone", "how are the retries?", "c-row-9"),
    ]);
    expect(said().some((s) => s.startsWith("Moved to"))).toBe(false);
    answers(BASE, "They're fine.");
    expect(said()).toContain("They're fine.");
  });

  it("gives a voice model where they went with the answer, as one result", () => {
    useSettings.setState({ voiceEngine: "gpt-live" });
    fresh().heard({ agent: "Allan", text: "how are the retries?", callId: "fc-1" });
    history([movedRow("old", "how are the retries?", "c-row-2"), movedRow("new", "how are the retries?", "c-row-2")]);
    answers(threadKey(BASE, "row-2"), "Two of three went through.");
    const results = vi.mocked(invoke).mock.calls.filter(([c]) => c === "voice_tool_result");
    expect(results).toEqual([["voice_tool_result", { callId: "fc-1", text: "Moved to Billing retries. Two of three went through." }]]);
  });
});
