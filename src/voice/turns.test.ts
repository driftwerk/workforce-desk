import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { emptyConversation, reduce, type ConversationState } from "../chat/conversation";
import { useChat } from "../chat/store";
import { useSettings } from "../settings/store";
import { FEATURES, type Agent, type ChatMessage, type HubAccount, type ServerMessage } from "../chat/types";
import { setDevToken } from "../hub/devTokens";
import { FakeSocket } from "../testing/sockets";
import { claimMode, owner, QUIET, useMic } from "./mic";
import { useVoiceStore } from "./store";
import { acknowledgement } from "./ack";
import { deskState } from "../restore/boot";
import { followVoiceChoices, setSpeed, useVoiceChoices } from "./choices";
import { bossTold, BOSS_QUIET_MS, endConversation, quickTold, REPLY_SILENCE_MS, sayInTalk, switchConversation, talkOrEnd, Turns } from "./useVoice";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-global-shortcut", () => ({ register: vi.fn(), unregister: vi.fn() }));

/** The chat store's own actions, before any test stands in for them. */
const realChat = useChat.getInitialState();

const atlas: Agent = { hubId: "local", id: "atlas", name: "Atlas", model: null, provider: null, isDefault: false };
const key = "local/atlas";

const answer = (content: string): ConversationState => ({
  ...emptyConversation(),
  connected: true,
  messages: [{ id: "a1", role: "assistant", content, status: "complete", at: "", tools: [] } satisfies ChatMessage],
});

/** Turns that stop waiting when the test ends. */
const made: Turns[] = [];
const fresh = (): Turns => {
  const turns = new Turns();
  made.push(turns);
  return turns;
};

const calls = (command: string) => vi.mocked(invoke).mock.calls.filter(([c]) => c === command);
const said = () => calls("voice_speak").map(([, a]) => (a as { text: string }).text);
const ack = (text: string) => acknowledgement(text)!;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockClear();
  useMic.setState(QUIET);
  useSettings.setState({ loaded: true, writtenReplies: [], voiceEngine: "cascade" });
  useVoiceChoices.setState({ agentVoices: {}, voiceSpeeds: {} });
  useVoiceStore.setState({ waiting: {}, speakingFor: null, thinking: false });
  useChat.setState({
    roster: [atlas],
    activeAgent: null,
    conversations: { [key]: { ...emptyConversation(), connected: true } },
    openDm: vi.fn(),
    watchDm: vi.fn(),
    send: vi.fn(() => true),
  });
});

afterEach(() => {
  made.splice(0).forEach((turns) => turns.stop());
  vi.useRealTimers();
});

const fish = { provider: "fish_audio", voice: "802e3bc2b27e49c2995d23ef70e6ac89" };
const heart = { provider: "kokoro", voice: "af_heart" };

describe("spoken turns", () => {
  it("hands a cloud model's request to the agent and its answer back as a tool result", () => {
    useSettings.setState({ voiceEngine: "gpt-live" });
    const turns = fresh();
    turns.heard({ agent: "Atlas", text: "did anything fail overnight?", callId: "fc-1" });
    expect(useChat.getState().send).toHaveBeenCalledWith(key, "did anything fail overnight?", {
      voice: { reply: "spoken", speech: { provider: "gpt-live" } },
    });
    vi.advanceTimersByTime(3_000);
    expect(calls("voice_speak")).toHaveLength(0);
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("**Two** tests failed.") } }));
    expect(calls("voice_tool_result")).toEqual([["voice_tool_result", { callId: "fc-1", text: "Two tests failed." }]]);
    expect(calls("voice_speak")).toHaveLength(0);
  });

  it("reads the cascade's answers aloud, saying at once that it's on the request", () => {
    const turns = fresh();
    turns.heard({ agent: "Atlas", text: "did anything fail overnight?" });
    expect(calls("voice_speak")).toEqual([["voice_speak", { text: ack("did anything fail overnight?"), voice: fish, meanwhile: true }]]);
    expect(useChat.getState().send).toHaveBeenCalledWith(key, "did anything fail overnight?", {
      voice: { reply: "spoken", speech: { provider: "fish_audio" } },
    });
    expect(useVoiceStore.getState().waiting).toEqual({ [key]: true });
    vi.advanceTimersByTime(60_000);
    expect(calls("voice_speak")).toHaveLength(1);
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Two tests failed.") } }));
    expect(calls("voice_speak").at(-1)).toEqual(["voice_speak", { text: "Two tests failed.", voice: fish }]);
    expect(calls("voice_tool_result")).toHaveLength(0);
    expect(useVoiceStore.getState()).toMatchObject({ waiting: {}, speakingFor: key, thinking: false });
  });

  it("says nothing before the answer to small talk", () => {
    fresh().heard({ agent: "Atlas", text: "Hey Atlas, how are you?" });
    vi.advanceTimersByTime(60_000);
    expect(calls("voice_speak")).toHaveLength(0);
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("All good.") } }));
    expect(said()).toEqual(["All good."]);
  });

  it("still says the answer when only what it said at once was stopped", () => {
    const turns = fresh();
    turns.heard({ agent: "Atlas", text: "check my email" });
    turns.stopped("barge-in");
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Nothing new.") } }));
    expect(said()).toEqual([ack("check my email"), "Nothing new."]);
  });

  it("says no more when Stop is pressed on what it said at once", () => {
    const turns = fresh();
    turns.heard({ agent: "Atlas", text: "check my email" });
    turns.stopped("asked");
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Nothing new.") } }));
    expect(said()).toEqual([ack("check my email")]);
  });

  it("gives the talking head the mood of each answer, or sorry when there's none, only while it's on", () => {
    useSettings.setState({ talkingHead: true });
    useVoiceStore.setState({ mood: "pleased" });
    const turns = fresh();
    turns.heard({ agent: "Atlas", text: "did anything fail overnight?", callId: "fc-1" });
    expect(useVoiceStore.getState().mood).toBe("neutral");
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Two tests failed.") } }));
    expect(useVoiceStore.getState().mood).toBe("sorry");
    turns.heard({ agent: "Nobody", text: "are you there?" });
    expect(useVoiceStore.getState().mood).toBe("sorry");

    useSettings.setState({ talkingHead: false });
    const off = fresh();
    off.heard({ agent: "Atlas", text: "anything new?", callId: "fc-2" });
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("All done, it passed.") } }));
    expect(useVoiceStore.getState().mood).toBe("neutral");
  });

  it("remembers who was last spoken to, through someone missing, until voice goes off", () => {
    useVoiceStore.setState({ talkingWith: null });
    const turns = fresh();
    turns.heard({ agent: "Atlas", text: "status?" });
    expect(useVoiceStore.getState().talkingWith).toBe(key);
    useVoiceStore.setState({ talkingWith: null });
    turns.heard({ agent: "Atlas", text: "status?", callId: "fc-3" });
    expect(useVoiceStore.getState().talkingWith).toBe(key);
    turns.heard({ agent: "Nobody", text: "are you there?" });
    expect(useVoiceStore.getState().talkingWith).toBe(key);
    turns.status({ state: "listening", conversation: null });
    expect(useVoiceStore.getState().talkingWith).toBe(key);
    turns.status({ state: "off" });
    expect(useVoiceStore.getState().talkingWith).toBeNull();
  });

  it("talks with whoever is called by name, through what's heard after, until someone else is spoken to", () => {
    const kai: Agent = { ...atlas, id: "kai", name: "Kai" };
    useChat.setState({ roster: [atlas, kai] });
    useVoiceStore.setState({ talkingWith: key });
    const turns = fresh();
    turns.status({ state: "heard-name", agent: "Kai" });
    expect(useVoiceStore.getState().talkingWith).toBe("local/kai");
    turns.status({ state: "transcribing" });
    expect(useVoiceStore.getState().talkingWith).toBe("local/kai");
  });

  it("talks with the agent a cloud session opened for, then whoever it's asked of", () => {
    const kai: Agent = { ...atlas, id: "kai", name: "Kai" };
    useChat.setState({ roster: [atlas, kai] });
    const turns = fresh();
    turns.status({ state: "live", agent: "Kai" });
    expect(useVoiceStore.getState().talkingWith).toBe("local/kai");
    turns.heard({ agent: "Atlas", text: "anything new?", callId: "fc-4" });
    turns.status({ state: "live", agent: "Kai" });
    turns.status({ state: "speaking" });
    turns.status({ state: "live", agent: "Kai" });
    expect(useVoiceStore.getState().talkingWith).toBe(key);
  });

  it("tells the model when it named someone who isn't there", () => {
    fresh().heard({ agent: "Scout", text: "run it", callId: "fc-2" });
    expect(calls("voice_tool_result")).toEqual([
      ["voice_tool_result", { callId: "fc-2", text: "There's no agent called Scout. The agents are Atlas." }],
    ]);
    expect(useChat.getState().send).not.toHaveBeenCalled();
  });

  it("reads an agent's answer in its own voice", () => {
    useVoiceChoices.setState({ agentVoices: { [key]: heart } });
    fresh().heard({ agent: "Atlas", text: "status?" });
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("All green.") } }));
    expect(calls("voice_speak").at(-1)).toEqual(["voice_speak", { text: "All green.", voice: heart }]);
  });

  it("reads an answer at the speed the agent set while answering", async () => {
    fresh().heard({ agent: "Atlas", text: "fala mais devagar" });
    await deskState.load().catch(() => undefined);
    const stop = followVoiceChoices();
    setSpeed(key, 0.75);
    stop();
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Claro, vou falar mais devagar.") } }));
    expect(calls("voice_speak").at(-1)).toEqual(["voice_speak", { text: "Claro, vou falar mais devagar.", voice: { ...fish, speed: 0.75 } }]);
  });

  it("tells the hub the voice an answer is read in, model and all", () => {
    useVoiceChoices.setState({ agentVoices: { [key]: { provider: "fish_audio", model: "s1", voice: "v" } } });
    fresh().heard({ agent: "Atlas", text: "status?" });
    expect(useChat.getState().send).toHaveBeenCalledWith(key, "status?", {
      voice: { reply: "spoken", speech: { provider: "fish_audio", model: "s1" } },
    });
  });
});

describe("spoken turns in a DM with the microphone", () => {
  const scout: Agent = { hubId: "local", id: "scout", name: "Scout", model: null, provider: null, isDefault: false };
  const scoutKey = "local/scout";

  let turns: Turns;
  beforeEach(() => {
    turns = fresh();
    useChat.setState((s) => ({
      roster: [atlas, scout],
      conversations: { ...s.conversations, [scoutKey]: { ...emptyConversation(), connected: true } },
    }));
  });
  afterEach(() => turns.stop());

  it("go to the DM talking, whatever name they open with, without opening anything", () => {
    useMic.setState({ talk: scoutKey });
    turns.heard({ agent: "Atlas", text: "Atlas, what about yours?" });
    expect(useChat.getState().send).toHaveBeenCalledWith(scoutKey, "Atlas, what about yours?", {
      voice: { reply: "spoken", speech: { provider: "fish_audio" } },
    });
    expect(useChat.getState().openDm).not.toHaveBeenCalled();
    expect(useChat.getState().watchDm).toHaveBeenCalledWith(scoutKey);
  });

  it("go to the DM holding to talk, which then gives the microphone back", () => {
    useMic.setState({ talk: scoutKey, hold: key, pressed: false });
    turns.heard({ agent: null, text: "and the build?" });
    expect(useChat.getState().send).toHaveBeenCalledWith(key, "and the build?", expect.anything());
    expect(useMic.getState()).toMatchObject({ hold: null, talk: scoutKey });
  });

  it("are answered in writing when the DM says so: sent as dictated, never read aloud", () => {
    useMic.setState({ talk: scoutKey });
    useSettings.setState({ writtenReplies: [scoutKey] });
    turns.heard({ agent: null, text: "note the release date" });
    expect(useChat.getState().send).toHaveBeenCalledWith(scoutKey, "note the release date", { voice: { reply: "written" } });
    useChat.setState((s) => ({ conversations: { ...s.conversations, [scoutKey]: answer("Noted: the 14th.") } }));
    expect(calls("voice_speak")).toHaveLength(0);
    expect(useVoiceStore.getState().waiting).toEqual({});
  });
});

/** A hub that says when turns end, sending these frames. */
const frames = (...sent: ServerMessage[]) => {
  for (const frame of sent)
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: reduce(s.conversations[key]!, frame) } }));
};
const streamed = (ref: string, text: string, speech?: string): ServerMessage[] => [
  { type: "stream_start", turn_ref: ref },
  { type: "stream_delta", turn_ref: ref, content: text, ...(speech ? { speech } : {}) },
  { type: "stream_end", turn_ref: ref },
];

/** The turn the next thing said gets, once the store has sent it, asked
 *  with the message of `clientId` where the hub names one. */
const sendsTurn = (ref: string, clientId?: string) =>
  useChat.setState({
    send: vi.fn(() => {
      useChat.setState((s) => {
        const c = s.conversations[key]!;
        const turn = {
          ref,
          replyId: null,
          text: "",
          working: null,
          tools: [],
          attachments: [],
          state: "live" as const,
          acked: false,
          ...(clientId ? { clientId } : {}),
        };
        return { conversations: { ...s.conversations, [key]: { ...c, turns: { ...c.turns, [ref]: turn } } } };
      });
      return true;
    }),
  });

describe("a spoken answer on a hub that says when turns end", () => {
  beforeEach(() => {
    useChat.setState({
      conversations: { [key]: { ...emptyConversation(), connected: true, features: new Set([FEATURES.stream, FEATURES.place]) } },
    });
    sendsTurn("t1");
  });

  it("says a line before a tool and the answer after it, not just the first", () => {
    const turns = fresh();
    turns.heard({ agent: "Atlas", text: "did the build pass?" });
    frames(...streamed("t1", "Let me check."));
    expect(said()).toEqual([ack("did the build pass?"), "Let me check."]);
    expect(useVoiceStore.getState().waiting).toEqual({ [key]: true });
    frames({ type: "tool_start", turn_ref: "t1", content: "logs" }, { type: "tool_end", turn_ref: "t1", content: "logs" });
    frames(...streamed("t1", "Two tests failed."));
    expect(said()).toEqual([ack("did the build pass?"), "Let me check.", "Two tests failed."]);
    frames({ type: "turn_end", turn_ref: "t1" });
    expect(useVoiceStore.getState().waiting).toEqual({});
    frames(...streamed("other", "Something later."));
    expect(calls("voice_speak")).toHaveLength(3);
  });

  it("says what the voice is to say, and shows what's to be shown", () => {
    fresh().heard({ agent: "Atlas", text: "did the build pass?" });
    frames(...streamed("t1", "Found it.", "(excited) Found it."));
    expect(calls("voice_speak").at(-1)![1]).toMatchObject({ text: "(excited) Found it." });
    expect(useChat.getState().conversations[key]!.messages.at(-1)!.content).toBe("Found it.");
  });

  it("hands a voice model all of the turn's answer, once, at its end", () => {
    useSettings.setState({ voiceEngine: "gpt-live" });
    fresh().heard({ agent: "Atlas", text: "did the build pass?", callId: "fc-1" });
    frames(...streamed("t1", "Let me check."));
    expect(calls("voice_tool_result")).toHaveLength(0);
    frames(...streamed("t1", "Two tests failed."), { type: "turn_end", turn_ref: "t1" });
    expect(calls("voice_tool_result")).toEqual([["voice_tool_result", { callId: "fc-1", text: "Let me check. Two tests failed." }]]);
    expect(calls("voice_speak")).toHaveLength(0);
  });

  it("stops waiting when a turn ends with no answer", () => {
    fresh().heard({ agent: "Atlas", text: "stop that" });
    frames({ type: "turn_end", turn_ref: "t1" });
    expect(useVoiceStore.getState().waiting).toEqual({});
    expect(calls("voice_speak")).toHaveLength(0);
  });

  it("says nothing more of an answer once it's been stopped", () => {
    const turns = fresh();
    turns.heard({ agent: "Atlas", text: "did the build pass?" });
    frames(...streamed("t1", "Let me check."));
    turns.stopped("barge-in");
    frames(...streamed("t1", "Two tests failed."));
    expect(said()).toEqual([ack("did the build pass?"), "Let me check."]);
  });

  it("speaks up again when something is said after that", () => {
    const turns = fresh();
    turns.heard({ agent: "Atlas", text: "did the build pass?" });
    frames(...streamed("t1", "Let me check."));
    turns.stopped("barge-in");
    frames(...streamed("t1", "Two tests failed."));
    sendsTurn("t2");
    turns.heard({ agent: "Atlas", text: "actually, which one?" });
    frames({ type: "injected" }, ...streamed("t1", "The first."));
    expect(said()).toEqual([ack("did the build pass?"), "Let me check.", "The first."]);
  });

  it("goes on to say the live turn's answer to what was absorbed into it", () => {
    const turns = fresh();
    turns.heard({ agent: "Atlas", text: "did the build pass?" });
    frames({ type: "stream_start", turn_ref: "t1" });
    sendsTurn("t2");
    turns.heard({ agent: "Atlas", text: "and yesterday?" });
    frames({ type: "injected" }, { type: "stream_delta", turn_ref: "t1", content: "Both days." }, { type: "stream_end", turn_ref: "t1" });
    expect(said()).toEqual([ack("did the build pass?"), "Both days."]);
    frames({ type: "turn_end", turn_ref: "t1" });
    expect(useVoiceStore.getState().waiting).toEqual({});
  });

  it("doesn't read out history brought in while it waits", () => {
    fresh().heard({ agent: "Atlas", text: "did the build pass?" });
    useChat.setState((s) => {
      const c = s.conversations[key]!;
      const old: ChatMessage = { id: "h", role: "assistant", content: "Last week.", status: "complete", at: "2020-01-01T00:00:00Z", tools: [] };
      return { conversations: { ...s.conversations, [key]: { ...c, messages: [old, ...c.messages] } } };
    });
    expect(said()).toEqual([ack("did the build pass?")]);
  });
});

describe("a spoken answer from a boss that runs its DM as one conversation", () => {
  /** The boss's own turn: its working note, streamed with no turn of yours. */
  const ownTurn = (note: string): ServerMessage[] => [
    { type: "typing" },
    { type: "stream_start" },
    { type: "stream_delta", content: note },
    { type: "stream_end" },
  ];
  const ownTurnEnds: ServerMessage = { type: "turn_end", id: "kept-1" };
  /** The hub takes what was said into the boss's conversation, ending its turn at once. */
  const given: ServerMessage = { type: "turn_end", turn_ref: "t1" };

  beforeEach(() => {
    useChat.setState({
      conversations: { [key]: { ...emptyConversation(), connected: true, endsOwn: true, features: new Set([FEATURES.stream, FEATURES.place]) } },
    });
    sendsTurn("t1");
  });

  it("says what it told you on the way and the closing words the hub told you, never its working notes", () => {
    const turns = fresh();
    useMic.setState({ talk: key });
    turns.heard({ agent: null, text: "how many tickets are open?" });
    frames(given);
    expect(useVoiceStore.getState().waiting).toEqual({ [key]: true });
    frames(...ownTurn("Checking the board."));
    expect(bossTold(key, "m1", "Counting now, answer in a minute.")).toBe(true);
    frames(...ownTurn("Counting."), ownTurnEnds);
    expect(useVoiceStore.getState().waiting).toEqual({ [key]: true });
    expect(bossTold(key, "kept-1", "Twelve are open.")).toBe(true);
    expect(said()).toEqual(["Counting now, answer in a minute.", "Twelve are open."]);
    expect(useVoiceStore.getState()).toMatchObject({ waiting: {}, thinking: false });
    expect(bossTold(key, "m3", "Something later.")).toBe(false);
    expect(said()).toHaveLength(2);
  });

  it("says each of its words once, however often they're delivered", () => {
    fresh().heard({ agent: "Atlas", text: "what's blocking the release?" });
    frames(given, ...ownTurn("Looking."));
    expect(bossTold(key, "m1", "Nothing new.")).toBe(true);
    expect(bossTold(key, "m1", "Nothing new.")).toBe(true);
    expect(said()).toEqual(["Nothing new."]);
  });

  it("says only what it told you when the hub keeps its closing words a working note, and stops waiting for them", () => {
    fresh().heard({ agent: "Atlas", text: "what's blocking the release?" });
    frames(given, ...ownTurn("Looking."));
    bossTold(key, "m1", "Nothing new.");
    frames(...ownTurn("Told them nothing is new."), ownTurnEnds);
    expect(said()).toEqual(["Nothing new."]);
    vi.advanceTimersByTime(BOSS_QUIET_MS - 1);
    expect(useVoiceStore.getState().waiting).toEqual({ [key]: true });
    vi.advanceTimersByTime(1);
    expect(useVoiceStore.getState().waiting).toEqual({});
    expect(bossTold(key, "m2", "Something later.")).toBe(false);
    expect(said()).toEqual(["Nothing new."]);
  });

  it("goes on waiting through another turn it takes to answer", () => {
    fresh().heard({ agent: "Atlas", text: "what's blocking the release?" });
    frames(given, ...ownTurn("Looking."), ownTurnEnds, ...ownTurn("Answering what was left."));
    vi.advanceTimersByTime(BOSS_QUIET_MS);
    expect(useVoiceStore.getState().waiting).toEqual({ [key]: true });
    frames(ownTurnEnds);
    expect(bossTold(key, "kept-1", "Nothing new.")).toBe(true);
    expect(said()).toEqual(["Nothing new."]);
    expect(useVoiceStore.getState().waiting).toEqual({});
  });

  it("takes its words told after its turn ended as more of the answer, until the closing words that turn kept", () => {
    fresh().heard({ agent: "Atlas", text: "what's blocking the release?" });
    frames(given, ...ownTurn("Checking."), ownTurnEnds);
    bossTold(key, "m1", "Two tickets are blocked.");
    expect(useVoiceStore.getState().waiting).toEqual({ [key]: true });
    bossTold(key, "kept-1", "Both wait on review.");
    expect(said()).toEqual(["Two tickets are blocked.", "Both wait on review."]);
    expect(useVoiceStore.getState().waiting).toEqual({});
  });

  it("is answered at its turn's end when its closing words came first", () => {
    fresh().heard({ agent: "Atlas", text: "what's blocking the release?" });
    frames(given, ...ownTurn("Checking."));
    bossTold(key, "m1", "Looking now.");
    bossTold(key, "kept-1", "Nothing is.");
    expect(useVoiceStore.getState().waiting).toEqual({ [key]: true });
    frames(ownTurnEnds);
    expect(said()).toEqual(["Looking now.", "Nothing is."]);
    expect(useVoiceStore.getState().waiting).toEqual({});
  });

  it("stops waiting on a boss that takes no turn for what it was given", () => {
    useSettings.setState({ voiceEngine: "gpt-live" });
    fresh().heard({ agent: "Atlas", text: "what's blocking the release?", callId: "fc-1" });
    frames(given);
    vi.advanceTimersByTime(BOSS_QUIET_MS - 1);
    expect(useVoiceStore.getState().waiting).toEqual({ [key]: true });
    vi.advanceTimersByTime(1);
    expect(calls("voice_tool_result")).toEqual([["voice_tool_result", { callId: "fc-1", text: "Atlas had nothing to say." }]]);
  });

  it("says the answer of a turn the hub ran itself, as any agent's", () => {
    sendsTurn("t1", "c1");
    fresh().heard({ agent: "Atlas", text: "what's blocking the release?" });
    frames(...ownTurn("A note of its own."), ownTurnEnds, ...streamed("t1", "Nothing is."));
    expect(said()).toEqual(["Nothing is."]);
    frames({ type: "turn_end", turn_ref: "t1" });
    expect(useVoiceStore.getState().waiting).toEqual({});
  });

  it("says nothing more once the conversation ended", () => {
    const turns = fresh();
    useMic.setState({ talk: key });
    turns.heard({ agent: null, text: "what's blocking the release?" });
    endConversation(key);
    frames(given, ...ownTurn("Looking."));
    expect(bossTold(key, "m1", "Nothing new.")).toBe(true);
    expect(said()).toEqual([]);
  });

  it("is answered in writing when the DM says so", () => {
    useMic.setState({ talk: key });
    useSettings.setState({ writtenReplies: [key] });
    fresh().heard({ agent: null, text: "note the release date" });
    frames(given, ...ownTurn("Noting."));
    expect(bossTold(key, "m1", "Noted: the 14th.")).toBe(true);
    expect(calls("voice_speak")).toHaveLength(0);
  });

  it("hands a voice model all its words at once, at their end", () => {
    useSettings.setState({ voiceEngine: "gpt-live" });
    fresh().heard({ agent: "Atlas", text: "what's blocking the release?", callId: "fc-1" });
    frames(given, ...ownTurn("Checking the board."));
    bossTold(key, "m1", "Two tickets are blocked.");
    expect(calls("voice_tool_result")).toHaveLength(0);
    frames(ownTurnEnds);
    bossTold(key, "kept-1", "**Both** wait on review.");
    expect(calls("voice_tool_result")).toEqual([["voice_tool_result", { callId: "fc-1", text: "Two tickets are blocked. Both wait on review." }]]);
  });

  it("tells a voice model when it had nothing to say", () => {
    useSettings.setState({ voiceEngine: "gpt-live" });
    fresh().heard({ agent: "Atlas", text: "thanks", callId: "fc-1" });
    frames(given, ...ownTurn("Reacting."), ownTurnEnds);
    vi.advanceTimersByTime(BOSS_QUIET_MS);
    expect(calls("voice_tool_result")).toEqual([["voice_tool_result", { callId: "fc-1", text: "Atlas had nothing to say." }]]);
  });

  it("leaves words of a boss nothing said aloud waits on, and of an agent whose turns answer, to be read as delivered", () => {
    fresh();
    expect(bossTold(key, "m1", "The export is merged.")).toBe(false);
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: { ...s.conversations[key]!, endsOwn: false } } }));
    made[0]!.heard({ agent: "Atlas", text: "what's blocking the release?" });
    expect(bossTold(key, "m1", "The export is merged.")).toBe(false);
    expect(said()).toEqual([]);
  });
});

describe("a quick reply to what was said aloud", () => {
  const quick = "Prod is checked; staging is next.";
  const conversation = (endsOwn: boolean, features: string[] = [FEATURES.stream, FEATURES.place, FEATURES.quickVoice]) =>
    useChat.setState({ conversations: { [key]: { ...emptyConversation(), connected: true, endsOwn, features: new Set(features) } } });
  const given: ServerMessage = { type: "turn_end", turn_ref: "t1" };
  /** The hub pushes the quick reply into the live conversation, outside any turn. */
  const pushed: ServerMessage = { type: "message", id: "q1", content: quick };
  const meanwhile = () => calls("voice_speak").map(([, a]) => (a as { meanwhile?: boolean }).meanwhile ?? false);

  beforeEach(() => sendsTurn("t1"));

  describe("from a boss that runs its DM as one conversation", () => {
    beforeEach(() => conversation(true));

    it("is said at once, and its answer after it", () => {
      fresh().heard({ agent: "Atlas", text: "is staging green?" });
      frames(given, pushed);
      expect(said()).toEqual([]);
      expect(quickTold(key, "q1", quick)).toBe(true);
      expect(said()).toEqual([quick]);
      expect(meanwhile()).toEqual([true]);
      expect(useVoiceStore.getState().waiting).toEqual({ [key]: true });
      expect(bossTold(key, "m1", "Staging is green too.")).toBe(true);
      expect(said()).toEqual([quick, "Staging is green too."]);
    });

    it("says of an answer that opens with it only what the answer adds, and nothing of one that repeats it", () => {
      const turns = fresh();
      turns.heard({ agent: "Atlas", text: "is staging green?" });
      frames(given);
      quickTold(key, "q1", quick);
      bossTold(key, "m1", `${quick} Both are green.`);
      expect(said()).toEqual([quick, "Both are green."]);
      sendsTurn("t2");
      turns.heard({ agent: "Atlas", text: "and prod?" });
      frames({ type: "turn_end", turn_ref: "t2" });
      quickTold(key, "q2", "Prod is green.");
      bossTold(key, "m2", "prod is green.");
      bossTold(key, "m3", "Prod is green.");
      expect(said()).toEqual([quick, "Both are green.", "Prod is green.", "Prod is green."]);
    });

    it("is said once, however often it's delivered", () => {
      fresh().heard({ agent: "Atlas", text: "is staging green?" });
      frames(given);
      expect(quickTold(key, "q1", quick)).toBe(true);
      expect(quickTold(key, "q1", quick)).toBe(true);
      expect(said()).toEqual([quick]);
    });

    it("is left to be read as delivered when nothing said aloud waits on it", () => {
      fresh();
      expect(quickTold(key, "q1", quick)).toBe(false);
      expect(said()).toEqual([]);
    });

    it("isn't said once the conversation ended", () => {
      const turns = fresh();
      useMic.setState({ talk: key });
      turns.heard({ agent: null, text: "is staging green?" });
      endConversation(key);
      expect(quickTold(key, "q1", quick)).toBe(true);
      expect(said()).toEqual([]);
    });

    it("still says the answer when only it was stopped, as what was said at once is, but no more once Stop is pressed", () => {
      const turns = fresh();
      turns.heard({ agent: "Atlas", text: "check my email" });
      frames(given);
      quickTold(key, "q1", "Two new, one from Sam.");
      turns.stopped("barge-in");
      bossTold(key, "m1", "Sam asks about Friday.");
      expect(said()).toEqual([ack("check my email"), "Two new, one from Sam.", "Sam asks about Friday."]);

      sendsTurn("t2");
      turns.heard({ agent: "Atlas", text: "check my calendar" });
      frames({ type: "turn_end", turn_ref: "t2" });
      quickTold(key, "q2", "Three meetings today.");
      turns.stopped("asked");
      bossTold(key, "m2", "The first is at ten.");
      expect(said().slice(3)).toEqual([ack("check my calendar"), "Three meetings today."]);
    });

    it("is said by Desk while a voice model waits, which is given only what the answer adds", () => {
      useSettings.setState({ voiceEngine: "gpt-live" });
      fresh().heard({ agent: "Atlas", text: "is staging green?", callId: "fc-1" });
      frames(given);
      quickTold(key, "q1", quick);
      expect(said()).toEqual([quick]);
      expect(calls("voice_tool_result")).toHaveLength(0);
      bossTold(key, "m1", `${quick} Both are green.`);
      frames({ type: "typing" }, { type: "stream_start" }, { type: "stream_end" }, { type: "turn_end", id: "kept-1" });
      bossTold(key, "kept-1", "Shipping next.");
      expect(calls("voice_tool_result")).toEqual([["voice_tool_result", { callId: "fc-1", text: "Both are green. Shipping next." }]]);
    });

    it("tells a voice model there's nothing to add when the answer only repeats it", () => {
      useSettings.setState({ voiceEngine: "gpt-live" });
      fresh().heard({ agent: "Atlas", text: "is staging green?", callId: "fc-1" });
      frames(given);
      quickTold(key, "q1", quick);
      vi.advanceTimersByTime(BOSS_QUIET_MS);
      expect(calls("voice_tool_result")).toEqual([["voice_tool_result", { callId: "fc-1", text: "Atlas had nothing to add." }]]);
    });
  });

  describe("from an agent whose turns answer", () => {
    beforeEach(() => conversation(false));

    it("is said once whether the conversation or the delivery brings it first", () => {
      const turns = fresh();
      turns.heard({ agent: "Atlas", text: "is staging green?" });
      frames(pushed);
      expect(said()).toEqual([quick]);
      expect(quickTold(key, "q1", quick)).toBe(true);
      frames(...streamed("t1", `${quick} Both are green.`));
      expect(said()).toEqual([quick, "Both are green."]);

      sendsTurn("t2");
      turns.heard({ agent: "Atlas", text: "and prod?" });
      expect(quickTold(key, "q2", "Prod is green.")).toBe(true);
      frames({ type: "message", id: "q2", content: "Prod is green." }, ...streamed("t2", "Deployed at noon."));
      expect(said()).toEqual([quick, "Both are green.", "Prod is green.", "Deployed at noon."]);
    });

    it("is said by Desk while a voice model waits, not given it again", () => {
      useSettings.setState({ voiceEngine: "gpt-live" });
      fresh().heard({ agent: "Atlas", text: "is staging green?", callId: "fc-1" });
      frames(pushed);
      expect(quickTold(key, "q1", quick)).toBe(true);
      expect(said()).toEqual([quick]);
      frames(...streamed("t1", "Both are green."), { type: "turn_end", turn_ref: "t1" });
      expect(calls("voice_tool_result")).toEqual([["voice_tool_result", { callId: "fc-1", text: "Both are green." }]]);
    });
  });

  describe("on a hub that doesn't have it heard", () => {
    it("changes nothing", () => {
      conversation(true, [FEATURES.stream, FEATURES.place]);
      const turns = fresh();
      turns.heard({ agent: "Atlas", text: "is staging green?" });
      frames(given, pushed);
      expect(quickTold(key, "q1", quick)).toBe(false);
      bossTold(key, "m1", `${quick} Both are green.`);
      expect(said()).toEqual([`${quick} Both are green.`]);

      conversation(false, [FEATURES.stream, FEATURES.place]);
      sendsTurn("t2");
      turns.heard({ agent: "Atlas", text: "and prod?" });
      frames({ type: "message", id: "q2", content: "Prod is green." });
      expect(quickTold(key, "q2", "Prod is green.")).toBe(false);
      frames(...streamed("t2", "Prod is green. Deployed at noon."));
      expect(said()).toEqual([`${quick} Both are green.`, "Prod is green.", "Prod is green. Deployed at noon."]);
    });
  });
});

describe("the engine that says a DM's answer", () => {
  beforeEach(() => {
    useChat.setState({
      conversations: { [key]: { ...emptyConversation(), connected: true } },
    });
  });

  const speaking = (turns: Turns) => turns.status({ state: "speaking" });
  const listening = (turns: Turns) => turns.status({ state: "listening", conversation: null });
  const flush = () => vi.advanceTimersByTimeAsync(0);

  it("stays up from a hold while what it says at once and then the answer are said, not while it's thought about", async () => {
    const turns = fresh();
    useMic.setState({ hold: key, pressed: false });
    turns.heard({ agent: null, text: "did the build pass?" });
    expect(claimMode()).toBe("held");
    await flush();
    speaking(turns);
    listening(turns);
    expect(claimMode()).toBeNull();
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Two tests.") } }));
    expect(claimMode()).toBe("held");
    await flush();
    speaking(turns);
    expect(claimMode()).toBe("held");
    listening(turns);
    expect(claimMode()).toBeNull();
  });

  it("isn't let go by a status from before the answer started", async () => {
    const turns = fresh();
    useMic.setState({ talk: key });
    turns.heard({ agent: null, text: "did the build pass?" });
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Two tests.") } }));
    useMic.setState({ talk: null });
    listening(turns);
    expect(claimMode()).toBe("held");
    await flush();
    speaking(turns);
    listening(turns);
    expect(claimMode()).toBeNull();
  });

  it("isn't held for an answer read out by name", () => {
    fresh().heard({ agent: "Atlas", text: "did the build pass?" });
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Two tests.") } }));
    expect(claimMode()).toBeNull();
    expect(said()).toEqual([ack("did the build pass?"), "Two tests."]);
  });

  it("lets go when there's nothing to say it with, and says so", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      command === "voice_speak" ? Promise.reject(new Error("Voice isn't running.")) : Promise.resolve(),
    );
    useMic.setState({ talk: key });
    fresh().heard({ agent: null, text: "did the build pass?" });
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Two tests.") } }));
    await flush();
    vi.mocked(invoke).mockImplementation(() => Promise.resolve());
    expect(useMic.getState().replying).toBe(0);
    expect(useVoiceStore.getState().error).toBe("Voice isn't running.");
  });

  it("says a reply that was only a direction, with nothing to read", () => {
    useMic.setState({ talk: key });
    fresh().heard({ agent: null, text: "tell me a joke" });
    const direction = { ...answer(""), messages: [{ ...answer("").messages[0]!, speech: "(laughing)" }] };
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: direction } }));
    expect(said()).toEqual(["(laughing)"]);
  });

  describe("when the engine doesn't say it's speaking", () => {
    /** An answer handed to the engine for a DM whose microphone was then given back. */
    const answered = async () => {
      const turns = fresh();
      useMic.setState({ talk: key });
      turns.heard({ agent: null, text: "how are you?" });
      useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Good, thanks.") } }));
      useMic.setState({ talk: null });
      await flush();
      expect(useMic.getState().replying).toBe(1);
      return turns;
    };

    beforeEach(() => useVoiceStore.setState({ status: { state: "listening", conversation: null } }));

    it("lets go after a while of what it said at once and the answer both", async () => {
      useMic.setState({ talk: key });
      fresh().heard({ agent: null, text: "did the build pass?" });
      useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Two tests.") } }));
      useMic.setState({ talk: null });
      await flush();
      expect(useMic.getState().replying).toBe(2);
      expect(claimMode()).toBe("held");
      await vi.advanceTimersByTimeAsync(REPLY_SILENCE_MS);
      expect(useMic.getState().replying).toBe(0);
    });

    it("lets go of the microphone after a while", async () => {
      await answered();
      expect(claimMode()).toBe("held");
      await vi.advanceTimersByTimeAsync(REPLY_SILENCE_MS);
      expect(useMic.getState().replying).toBe(0);
      expect(claimMode()).toBeNull();
    });

    it("lets go as soon as speech is reported stopped", async () => {
      const turns = await answered();
      turns.stopped("barge-in");
      expect(useMic.getState().replying).toBe(0);
    });

    it("lets go a while after the turn ends, too", async () => {
      await answered();
      await vi.advanceTimersByTimeAsync(REPLY_SILENCE_MS - 1);
      useMic.setState({ replying: 1 });
      made.splice(0).forEach((turns) => turns.stop());
      await vi.advanceTimersByTimeAsync(REPLY_SILENCE_MS);
      expect(useMic.getState().replying).toBe(0);
    });

    it("doesn't cut off a long reply that is being spoken", async () => {
      const turns = await answered();
      const speaking = { state: "speaking" } as const;
      turns.status(speaking);
      useVoiceStore.setState({ status: speaking });
      await vi.advanceTimersByTimeAsync(10 * REPLY_SILENCE_MS);
      expect(useMic.getState().replying).toBe(1);
      turns.status({ state: "listening", conversation: null });
      expect(useMic.getState().replying).toBe(0);
    });
  });

  it("ending the conversation stops it, and what's left isn't said", () => {
    const turns = fresh();
    useMic.setState({ talk: key });
    turns.heard({ agent: null, text: "did the build pass?" });
    endConversation(key);
    expect(useMic.getState().talk).toBeNull();
    expect(calls("voice_stop_speaking")).toHaveLength(1);
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Two tests.") } }));
    expect(said()).toEqual([ack("did the build pass?")]);
  });

  it("moving the conversation to another agent stops what the first was saying, and hears the next", () => {
    const turns = fresh();
    useMic.setState({ talk: key });
    turns.heard({ agent: null, text: "did the build pass?" });
    switchConversation("local/scout");
    expect(useMic.getState()).toMatchObject({ talk: "local/scout", from: key });
    expect(calls("voice_stop_speaking")).toHaveLength(1);
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: answer("Two tests.") } }));
    expect(said()).toEqual([ack("did the build pass?")]);
    switchConversation("local/scout");
    expect(calls("voice_stop_speaking")).toHaveLength(1);
  });

  it("the talk button starts a conversation, and ends one", () => {
    talkOrEnd(key);
    expect(useMic.getState().talk).toBe(key);
    expect(calls("voice_stop_speaking")).toHaveLength(0);
    talkOrEnd(key);
    expect(useMic.getState().talk).toBeNull();
    expect(calls("voice_stop_speaking")).toHaveLength(1);
  });

  it("the talk button in another agent's DM moves the conversation there", () => {
    talkOrEnd(key);
    talkOrEnd("local/scout");
    expect(useMic.getState()).toMatchObject({ talk: "local/scout", from: key });
    expect(calls("voice_stop_speaking")).toHaveLength(1);
  });
});

describe("spoken turns by name, through the chat store", () => {
  const local: HubAccount = { id: "local", label: "This computer", url: "http://127.0.0.1:9", local: true, revision: "t" };
  const desk: Agent = { ...atlas, id: "desk", name: "Desk" };
  const robin: Agent = { ...atlas, id: "robin", name: "Robin" };
  const features = [FEATURES.place, FEATURES.stream, FEATURES.queue, FEATURES.clientIds];

  const connect = async (id: string) => {
    const socket = FakeSocket.find("/ws", id)!;
    await Promise.resolve();
    socket.receive({ type: "connected", session_id: `s-${id}`, features });
    await vi.advanceTimersByTimeAsync(150);
    return socket;
  };

  let turns: Turns;
  beforeEach(() => {
    vi.stubGlobal("WebSocket", FakeSocket);
    FakeSocket.reset();
    setDevToken("local", "tok");
    useVoiceChoices.setState({ agentVoices: { "local/robin": { provider: "fish_audio", model: "s2.1-pro", voice: "v" } } });
    useChat.setState({ hubs: [local], roster: [desk, robin], conversations: {}, openDm: realChat.openDm, watchDm: realChat.watchDm, send: realChat.send });
    turns = fresh();
  });
  afterEach(() => {
    ["local/desk", "local/robin"].forEach((k) => useChat.getState().forget(k));
    vi.unstubAllGlobals();
  });

  it("reach the named agent's DM, in its voice", async () => {
    turns.heard({ agent: "Robin", text: "How are you?" });
    const socket = await connect("robin");
    expect(socket.chats.map((c) => [c.content, (c.desk as { voice?: unknown }).voice])).toEqual([
      ["How are you?", { reply: "spoken", speech: { provider: "fish_audio", model: "s2.1-pro" } }],
    ]);
    expect(useChat.getState().activeAgent).toBe("local/robin");
  });

  it("reach the named agent, not the one a spoken conversation just ended with", async () => {
    talkOrEnd("local/desk");
    turns.heard({ agent: null, text: "Keep me informed" });
    const deskSocket = await connect("desk");
    endConversation("local/desk");
    expect(owner()).toBeNull();
    turns.heard({ agent: "Robin", text: "How are you?" });
    const robinSocket = await connect("robin");
    expect(robinSocket.chats.map((c) => c.content)).toEqual(["How are you?"]);
    expect(deskSocket.chats.map((c) => c.content)).toEqual(["Keep me informed"]);
  });

  it.each([
    ["a name is heard", (t: Turns) => t.status({ state: "heard-name", agent: "Robin" })],
    ["something is transcribed", (t: Turns) => t.status({ state: "transcribing" })],
    ["voice is turned off", (t: Turns) => t.status({ state: "off" })],
    ["something is said to an agent", (t: Turns) => t.heard({ agent: "Robin", text: "How are you?" })],
  ])("say why what was heard went nowhere until %s", (_, next) => {
    useVoiceStore.setState({ notice: "Heard “Robin”, but couldn’t make out what was said." });
    turns.status({ state: "listening", conversation: null });
    turns.status({ state: "speaking" });
    expect(useVoiceStore.getState().notice).not.toBeNull();
    next(turns);
    expect(useVoiceStore.getState().notice).toBeNull();
  });
});

describe("an exercise answered in a talk", () => {
  it("is said in the talk, so its answer is read aloud", () => {
    const turns = fresh();
    useMic.setState({ ...QUIET, talk: key, since: 1 });
    expect(sayInTalk(key, "Quiz: 2 of 3.\n\n```json\n{}\n```", "Quiz: 2 of 3.")).toBe(true);
    expect(useChat.getState().send).toHaveBeenCalledWith(key, "Quiz: 2 of 3.\n\n```json\n{}\n```", {
      voice: { reply: "spoken", speech: expect.anything() },
    });
    expect(useVoiceStore.getState().transcript).toBe("Quiz: 2 of 3.");
    expect(calls("voice_speak")).toHaveLength(0);
    turns.stop();
    expect(sayInTalk(key, "again", "again")).toBe(false);
  });

  it("is typed when that DM isn't talking, or answers in writing", () => {
    fresh();
    expect(sayInTalk(key, "Quiz: 2 of 3.", "Quiz: 2 of 3.")).toBe(false);
    useMic.setState({ ...QUIET, talk: "local/other", since: 1 });
    expect(sayInTalk(key, "Quiz: 2 of 3.", "Quiz: 2 of 3.")).toBe(false);
    useMic.setState({ ...QUIET, talk: key, since: 1 });
    useSettings.setState({ writtenReplies: [key] });
    expect(sayInTalk(key, "Quiz: 2 of 3.", "Quiz: 2 of 3.")).toBe(false);
    expect(useChat.getState().send).not.toHaveBeenCalled();
  });
});
