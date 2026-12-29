import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeSocket } from "../testing/sockets";
import {
  Conversation,
  disconnected,
  emptyConversation,
  finishedAnswers,
  FRAME_MS,
  reduce,
  resynced,
  statusOf,
  toShow,
  wsPath,
  type ConversationState,
} from "./conversation";
import { isWorkingNote } from "./notes";
import { ALIVE_GRACE_MS, isRunning, STREAM_END_GRACE_MS } from "./store";
import { FEATURES, type DeskTurn, type HubAccount, type ServerMessage } from "./types";

const run = (
  msgs: ServerMessage[],
  from: ConversationState = emptyConversation(),
) => msgs.reduce(reduce, from);

describe("conversation", () => {
  it("assembles a streamed answer and closes it", () => {
    const s = run([
      { type: "connected", session_id: "s1" },
      { type: "typing" },
      { type: "stream_start" },
      { type: "stream_delta", content: "Three items " },
      { type: "stream_delta", content: "are open." },
      { type: "stream_end" },
    ]);
    expect(s.sessionId).toBe("s1");
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]).toMatchObject({
      role: "assistant",
      content: "Three items are open.",
      status: "complete",
    });
    expect(s.streaming).toBe(false);
  });

  it("keeps what a spoken answer says beside what it shows", () => {
    const s = run([
      { type: "stream_start" },
      { type: "stream_delta", content: "", speech: "(excited) " },
      { type: "stream_delta", content: "Found it. ", speech: "Found it. " },
      { type: "stream_delta", content: "Well, " },
      { type: "stream_delta", content: "yes.", speech: "(sighing) yes." },
      { type: "stream_end" },
    ]);
    expect(s.messages[0]).toMatchObject({
      content: "Found it. Well, yes.",
      speech: "(excited) Found it. Well, (sighing) yes.",
    });
    const whole = run([
      { type: "message", content: "Done.", speech: "(calm) Done." },
    ]);
    expect(whole.messages[0]).toMatchObject({
      content: "Done.",
      speech: "(calm) Done.",
    });
  });

  it("leaves no bubble for an answer that was only said", () => {
    const s = run([
      { type: "stream_start" },
      { type: "stream_delta", content: "", speech: "(laughing)" },
      { type: "stream_end" },
    ]);
    expect(s.messages[0]).toMatchObject({
      content: "",
      speech: "(laughing)",
      status: "complete",
    });
    expect(toShow(s.messages)).toEqual([]);
    const written = run([
      { type: "stream_start" },
      { type: "stream_delta", content: "Ha.", speech: "(laughing) Ha." },
      { type: "stream_end" },
    ]);
    expect(toShow(written.messages)).toEqual(written.messages);
    // A voice that takes no directions: nothing to say or read at all.
    const silent = run([{ type: "stream_start" }, { type: "stream_end" }]);
    expect(toShow(silent.messages)).toEqual([]);
  });

  it("has no speech for an answer that says what it shows", () => {
    const s = run([
      { type: "stream_start" },
      { type: "stream_delta", content: "Plain." },
      { type: "stream_end" },
    ]);
    expect(s.messages[0]).toMatchObject({ content: "Plain." });
    expect(s.messages[0]!.speech).toBeUndefined();
  });

  it("says what was shown before a reconnect, and what's spoken after it", () => {
    const s = run([
      { type: "turn_snapshot", id: "r", text: "Found it. " },
      { type: "stream_delta", content: "Well.", speech: "(sighing) Well." },
    ]);
    expect(s.messages[0]).toMatchObject({
      content: "Found it. Well.",
      speech: "Found it. (sighing) Well.",
    });
  });

  it("does not repeat a streamed answer the hub also sends whole", () => {
    const s = run([
      { type: "stream_start" },
      { type: "stream_delta", content: "Done." },
      { type: "stream_end" },
      { type: "message", content: "Done." },
    ]);
    expect(s.messages).toHaveLength(1);
  });

  it("drops a discarded stream and tracks tools on the answer", () => {
    const s = run([
      { type: "stream_start" },
      { type: "stream_delta", content: "wrong" },
      { type: "stream_discard" },
      { type: "tool_start", content: "memory.recall" },
      { type: "tool_end" },
      { type: "message", content: "Right." },
    ]);
    expect(s.messages.map((m) => m.content)).toEqual(["Right."]);
    expect(s.messages[0]!.tools).toEqual([
      { name: "memory.recall", done: true, startedAt: expect.any(Number), endedAt: expect.any(Number) },
    ]);
  });

  it("ends a call whose end never came once its turn is over, stopped or failed", () => {
    for (const over of [{ type: "turn_end" }, { type: "error", error: "Stopped." }] as const) {
      const s = run([{ type: "tool_start", content: "theme.propose: Moss" }, over]);
      expect(s.messages[0]!.tools).toEqual([{ name: "theme.propose: Moss", done: true, startedAt: expect.any(Number), endedAt: expect.any(Number) }]);
    }
  });

  it("leaves a call running when another turn ends: a send of yours refused, or handed to a boss whose own turn runs on", () => {
    for (const other of [{ type: "turn_end", turn_ref: "r9" }, { type: "error", turn_ref: "r9", content: "busy" }] as const) {
      const s = run([{ type: "tool_start", content: "connections.setup: GitHub" }, other]);
      expect(s.messages[0]!.tools[0]).toMatchObject({ done: false });
    }
  });

  it("keeps what a boss's silent turn is doing from its beats, and forgets it once the turn ends", () => {
    const boss: ConversationState = { ...emptyConversation(), connected: true, endsOwn: true, features: new Set([FEATURES.stream, FEATURES.clientIds]) };
    const since = "2026-12-22T09:00:00Z";
    const doing = run([{ type: "turn_alive", since, doing: { kind: "tool", tool: "crew.sessions", since } }], boss);
    expect(doing.ownDoing).toEqual({ kind: "tool", tool: "crew.sessions", since: Date.parse(since) });
    expect(run([{ type: "turn_alive", since }], doing).ownDoing).toBeUndefined();
    expect(run([{ type: "turn_end" }], doing).ownDoing).toBeUndefined();
  });

  it("looks for a boss turn's closing words only since the last one, whose end was lost, was taken as over", () => {
    const boss: ConversationState = { ...emptyConversation(), connected: true, endsOwn: true, features: new Set([FEATURES.stream, FEATURES.clientIds]) };
    const lost = resynced(run([{ type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "Making one." }], boss), Date.now() + 1);
    const s = run([{ type: "turn_alive" }, { type: "tool_start", content: "theme.propose: Fern" }, { type: "tool_end" }, { type: "turn_end", id: "R2" }], lost);
    expect(s.messages.map((m) => [m.id === "R2", m.content])).toEqual([
      [false, "Making one."],
      [false, ""],
    ]);
  });

  it("leaves a boss's own note being said when another turn ends, never a row it can't place", () => {
    const boss: ConversationState = { ...emptyConversation(), connected: true, endsOwn: true, features: new Set([FEATURES.stream, FEATURES.clientIds]) };
    const unplaced = { id: "x", role: "assistant" as const, content: "Elsewhere", status: "streaming" as const, tools: [], at: new Date().toISOString() };
    const s = run([{ type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "Mine" }], boss);
    expect(run([{ type: "turn_end", turn_ref: "t9" }], { ...s, messages: [...s.messages, unplaced] }).messages.map((m) => [m.content, m.status])).toEqual([
      ["Mine", "streaming"],
      ["Elsewhere", "complete"],
    ]);
  });

  it("never puts a boss's own call on an answer to something you sent", () => {
    const boss: ConversationState = { ...emptyConversation(), connected: true, endsOwn: true, features: new Set([FEATURES.stream, FEATURES.clientIds]) };
    const s = run(
      [
        { type: "stream_start", turn_ref: "t1" },
        { type: "stream_delta", turn_ref: "t1", content: "Hi." },
        { type: "stream_end", turn_ref: "t1" },
        { type: "turn_end", turn_ref: "t1" },
        { type: "turn_alive" },
        { type: "tool_start", content: "theme.propose: Moss" },
      ],
      boss,
    );
    expect(s.messages.map((m) => [m.content, m.tools.map((t) => t.name)])).toEqual([
      ["Hi.", []],
      ["", ["theme.propose: Moss"]],
    ]);
  });

  it("starts a boss's next own turn on a note of its own, never on the one its last turn closed", () => {
    const boss: ConversationState = { ...emptyConversation(), connected: true, endsOwn: true, features: new Set([FEATURES.stream, FEATURES.clientIds]) };
    const s = run(
      [
        { type: "turn_alive" },
        { type: "stream_start" },
        { type: "stream_delta", content: "Done." },
        { type: "stream_end" },
        { type: "turn_end", id: "R1" },
        { type: "turn_alive" },
        { type: "tool_start", content: "theme.propose: Moss" },
      ],
      boss,
    );
    expect(s.messages.map((m) => [m.id === "R1", m.tools.map((t) => t.name)])).toEqual([
      [true, []],
      [false, ["theme.propose: Moss"]],
    ]);
  });

  it("says what the agent is doing until the answer is in", () => {
    const steps = [
      { type: "typing" },
      { type: "tool_start", content: "memory.recall: token refresh" },
      { type: "tool_end" },
      { type: "stream_start" },
    ].reduce<ConversationState[]>(
      (acc, m) => [...acc, reduce(acc.at(-1)!, m)],
      [emptyConversation()],
    );
    expect(steps.slice(1).map((s) => s.working?.step)).toEqual([
      "Thinking",
      "memory.recall — token refresh",
      "Thinking",
      "Writing",
    ]);
    const since = steps[1]!.working!.since;
    expect(steps.slice(1).every((s) => s.working?.since === since)).toBe(true);
    expect(reduce(steps.at(-1)!, { type: "stream_end" }).working).toBeNull();
    expect(reduce(steps[1]!, { type: "error", error: "x" }).working).toBeNull();
  });

  it("streams an answer into the message its tools ran in", () => {
    const s = run([
      { type: "tool_start", content: "memory: releases" },
      { type: "tool_end" },
      { type: "stream_start" },
      { type: "stream_delta", content: "Nothing saved." },
      { type: "stream_end" },
    ]);
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]).toMatchObject({
      content: "Nothing saved.",
      status: "complete",
      tools: [{ name: "memory: releases", done: true }],
    });
  });

  it("shows errors as system messages", () => {
    const s = run([{ type: "error", error: "Unknown agent: x" }]);
    expect(s.messages[0]).toMatchObject({
      role: "system",
      status: "error",
      content: "Unknown agent: x",
    });
  });

  it("reports an answer once, when it completes", () => {
    const streaming = run([
      { type: "stream_start" },
      { type: "stream_delta", content: "Done." },
    ]);
    expect(finishedAnswers(emptyConversation(), streaming)).toEqual([]);
    const done = reduce(streaming, { type: "stream_end" });
    expect(finishedAnswers(streaming, done).map((m) => m.content)).toEqual([
      "Done.",
    ]);
    expect(
      finishedAnswers(
        done,
        reduce(done, { type: "message", content: "Done." }),
      ),
    ).toEqual([]);
  });

  it("connects on the desk channel, naming no token", () => {
    const url = new URL(wsPath("allan"), "ws://hub.invalid");
    expect(url.pathname).toBe("/ws");
    expect(url.searchParams.has("token")).toBe(false);
    expect([...url.searchParams.keys()].sort()).toEqual([
      "accept",
      "agent_id",
      "card",
      "channel",
      "channels",
      "desk",
      "resync",
      "rich",
    ]);
    expect(url.searchParams.get("channel")).toBe("desk");
    expect(url.searchParams.get("agent_id")).toBe("allan");
    expect(url.searchParams.get("rich")).toBe(
      "tables,charts,forms,maps,diagrams,images,learning,chart_specs",
    );
    const room = new URL(wsPath("allan", "desk:release"), "ws://hub.invalid");
    expect(room.searchParams.get("channel")).toBe("desk:release");
    expect(room.searchParams.has("card")).toBe(false);
    expect(url.searchParams.get("channels")).toBe("1");
    expect(room.searchParams.has("channels")).toBe(false);
    expect(room.searchParams.get("resync")).toBe("1");
    expect(url.searchParams.get("desk")).toBe("1");
    expect(url.searchParams.get("accept")).toBe("*/*");
  });

  it("asks only for what the native side lets through to a hub", async () => {
    const fs = (await import("node:fs" as string)) as {
      readFileSync: (path: string, enc: "utf8") => string;
    };
    const native = fs.readFileSync("src-tauri/src/hub_io.rs", "utf8");
    const allowed = new Set(
      [
        ...native
          .match(/\(\s*"\/ws",\s*&\[([^\]]*)\]/)![1]!
          .matchAll(/"([^"]+)"/g),
      ].map((m) => m[1]),
    );
    for (const channel of ["desk", "desk:release"]) {
      const keys = [
        ...new URL(
          wsPath("allan", channel),
          "ws://hub.invalid",
        ).searchParams.keys(),
      ];
      expect(keys.filter((k) => !allowed.has(k))).toEqual([]);
    }
  });

  it("keeps what an overseer's answer offers to act on, whichever copy of the answer carries it", () => {
    const desk = {
      approvals: [
        { sessionId: "s1", approvalId: "a1", summary: "Run npm install?" },
      ],
    };
    const whole = run([
      { type: "message", content: "It wants to install.", desk },
    ]);
    expect(whole.messages[0]!.desk).toEqual(desk);
    const repeated = run([
      { type: "stream_start" },
      { type: "stream_delta", content: "Done." },
      { type: "stream_end" },
      { type: "message", content: "Done.", desk },
    ]);
    expect(repeated.messages).toHaveLength(1);
    expect(repeated.messages[0]!.desk).toEqual(desk);
    const onEnd = run([
      { type: "stream_start" },
      { type: "stream_delta", content: "Done." },
      { type: "stream_end", desk },
    ]);
    expect(onEnd.messages[0]!.desk).toEqual(desk);
    expect(
      run([{ type: "message", content: "Plain." }]).messages[0]!.desk,
    ).toBeUndefined();
  });

  it("knows a turn you didn't start from one you did", () => {
    const theirs = run([{ type: "typing" }]);
    expect(theirs.unprompted).toBe(true);
    expect(
      run(
        [{ type: "stream_start" }, { type: "stream_delta", content: "Green." }],
        theirs,
      ).unprompted,
    ).toBe(true);
    expect(run([{ type: "message", content: "Green." }], theirs)).toMatchObject(
      { unprompted: false, working: null },
    );
    const yours = run([{ type: "typing" }], {
      ...emptyConversation(),
      working: { since: 0, at: 0, phase: "sending", step: "Sending" },
    });
    expect(yours.unprompted).toBe(false);
    expect(
      run([{ type: "message", content: "An answer the socket repeats" }])
        .unprompted,
    ).toBe(false);
  });

  describe("a turn nothing you sent started", () => {
    const streams: ConversationState = { ...emptyConversation(), connected: true, features: new Set([FEATURES.stream]) };
    const boss: ConversationState = { ...streams, endsOwn: true };
    const answer = (text: string): ServerMessage[] => [{ type: "typing" }, { type: "stream_start" }, { type: "stream_delta", content: text }, { type: "stream_end" }];
    const tool: ServerMessage[] = [{ type: "tool_start", content: "crew.watch" }, { type: "tool_end" }];
    /** Each state the turn's frames leave, after `from`. */
    const states = (msgs: ServerMessage[], from: ConversationState) =>
      msgs.reduce<ConversationState[]>((all, m) => [...all, reduce(all.at(-1) ?? from, m)], []);

    it("ends at each answer outside a boss's DM, as it always has", () => {
      const ended = run([...tool, ...answer("Looking.")], streams);
      expect(ended).toMatchObject({ unprompted: false, working: null });
      expect(isRunning(ended)).toBe(false);
    });

    it("runs on between its answers in a boss's DM, from its first turn until it ends", () => {
      const turn = states([...answer("Looking."), ...tool, ...answer("Merged.")], boss);
      expect(turn.map((c) => [c.unprompted, isRunning(c)])).toEqual(turn.map(() => [true, true]));
      const ended = reduce(turn.at(-1)!, { type: "turn_end" });
      expect(ended).toMatchObject({ unprompted: false, working: null, turns: {} });
      expect(isRunning(ended)).toBe(false);
    });

    it("keeps in a boss's DM the id its own turn's end kept its closing words under, until another ends", () => {
      const kept = run([...answer("Merged."), { type: "turn_end", id: "kept-1" }], boss);
      expect(kept.closedWith).toBe("kept-1");
      expect(reduce(kept, { type: "turn_end", turn_ref: "t1" }).closedWith).toBe("kept-1");
      expect(run([...answer("Again."), { type: "turn_end" }], kept).closedWith).toBeUndefined();
      expect(run([...answer("Again."), { type: "error", error: "failed" }], kept).closedWith).toBeUndefined();
      expect(run([...answer("Merged."), { type: "turn_end", id: "kept-1" }], streams).closedWith).toBeUndefined();
    });

    it("stops running a grace after its last frame when its end never comes", () => {
      const between = run(answer("Looking."), boss);
      expect(isRunning(between, between.heardAt! + STREAM_END_GRACE_MS - 1)).toBe(true);
      expect(isRunning(between, between.heardAt! + STREAM_END_GRACE_MS)).toBe(false);
    });

    it("works on between its answers while the hub says it still runs, until it ends", () => {
      const alive: ServerMessage = { type: "turn_alive", since: "2026-12-14T07:31:00Z" };
      const turn = states([alive, ...answer("Looking."), ...tool, alive, ...answer("Grouped.")], boss);
      expect(turn.every((c) => c.unprompted && c.working !== null && isRunning(c))).toBe(true);
      expect(turn[0]!.working).toMatchObject({ since: Date.parse("2026-12-14T07:31:00Z"), step: "Thinking" });
      expect(turn.at(-1)!.working!.since).toBe(turn[0]!.working!.since);
      const ended = reduce(turn.at(-1)!, { type: "turn_end" });
      expect(ended).toMatchObject({ unprompted: false, working: null });
      expect(isRunning(ended)).toBe(false);
    });

    it("stops running three beats after its last when its end never comes", () => {
      const quiet = run([{ type: "turn_alive" }, ...answer("Looking.")], boss);
      expect(isRunning(quiet, quiet.heardAt! + ALIVE_GRACE_MS - 1)).toBe(true);
      expect(isRunning(quiet, quiet.heardAt! + ALIVE_GRACE_MS)).toBe(false);
    });

    it("takes its next turn as one that never beats until the hub says it does", () => {
      const ended = run([{ type: "turn_alive" }, ...answer("Looking."), { type: "turn_end" }], boss);
      expect(ended).toMatchObject({ beats: undefined, ownSince: undefined });
      const next = run(answer("Merged."), ended);
      expect(isRunning(next, next.heardAt! + STREAM_END_GRACE_MS)).toBe(false);
    });

    it("never takes an earlier turn's words for the closing words of this one", () => {
      const earlier = run([...answer("Looked."), { type: "turn_end" }], boss);
      const said = run([{ type: "turn_alive" }, { type: "message", content: "Done.", id: "told-1" }], {
        ...earlier,
        messages: earlier.messages.map((m) => ({ ...m, at: new Date(0).toISOString() })),
      });
      const ended = reduce(said, { type: "turn_end", id: "reply-1" });
      expect(ended.messages.map((m) => m.content)).toEqual(["Looked.", "Done."]);
      expect(ended.messages.some((m) => m.id === "reply-1")).toBe(false);
    });

    it("keeps its closing words last, as of its end, under the id they are kept by", () => {
      const said = run([...answer("Here they are, by theme."), { type: "message", content: "Still grouping.", id: "told-1" }], boss);
      const ended = reduce(said, { type: "turn_end", id: "reply-1" });
      expect(ended.messages.map((m) => [m.id, m.content])).toEqual([
        ["told-1", "Still grouping."],
        ["reply-1", "Here they are, by theme."],
      ]);
      expect(Date.parse(ended.messages.at(-1)!.at)).toBeGreaterThanOrEqual(Date.parse(said.messages[0]!.at));
      const kept = reduce({ ...said, messages: [...said.messages, { ...said.messages[0]!, id: "reply-1" }] }, { type: "turn_end", id: "reply-1" });
      expect(kept.messages.map((m) => m.id)).toEqual([said.messages[0]!.id, "told-1", "reply-1"]);
    });

    it("shows what it says live as working notes, as the hub keeps them, and its closing words as one once it ends", () => {
      const said = run([...tool, ...answer("Looking."), { type: "message", content: "Two tickets are blocked.", id: "told-1" }, ...answer("Both wait on review.")], boss);
      expect(said.messages.map((m) => [m.content, !!m.note])).toEqual([
        ["Looking.", true],
        ["Two tickets are blocked.", false],
        ["Both wait on review.", true],
      ]);
      const ended = reduce(said, { type: "turn_end", id: "reply-1" });
      expect(ended.messages.at(-1)).toMatchObject({ id: "reply-1", content: "Both wait on review.", note: true, status: "complete" });
      const snapshot = run([{ type: "turn_snapshot", id: "live-1", text: "Grouping." }], boss);
      expect(snapshot.messages[0]).toMatchObject({ id: "live-1", note: true });
    });

    it("shows its closing words told you once, whether the turn's end or the told word comes first", () => {
      const said = run([...tool, ...answer("Both wait on review.")], boss);
      const told: ServerMessage = { type: "message", content: "Both wait on review.", id: "reply-1" };
      const end: ServerMessage = { type: "turn_end", id: "reply-1" };
      for (const frames of [
        [told, end],
        [end, told],
      ]) {
        const shown = run(frames, said).messages.filter((m) => !isWorkingNote(m));
        expect(shown.map((m) => [m.id, m.content])).toEqual([["reply-1", "Both wait on review."]]);
      }
    });

    it("never takes a word it told you for its closing words", () => {
      const said = run([...answer("Looking."), { type: "message", content: "Two tickets are blocked." }], boss);
      const ended = reduce(said, { type: "turn_end", id: "reply-1" });
      expect(ended.messages.map((m) => [m.id === "reply-1", m.content, !!m.note])).toEqual([
        [false, "Two tickets are blocked.", false],
        [true, "Looking.", true],
      ]);
    });

    it("shows an answer to you as one, outside a boss's own turn or DM", () => {
      const ofYours: ServerMessage[] = [{ type: "stream_start", turn_ref: "r1" }, { type: "stream_delta", turn_ref: "r1", content: "Green." }, { type: "stream_end", turn_ref: "r1" }];
      expect(run(ofYours, boss).messages.some((m) => m.note)).toBe(false);
      expect(run([...tool, ...answer("Looking.")], streams).messages.some((m) => m.note)).toBe(false);
    });

    it("ends on its error, and never holds a turn of yours", () => {
      expect(run([...answer("Looking."), { type: "error", error: "It broke" }], boss)).toMatchObject({ unprompted: false });
      expect(run([{ type: "typing", turn_ref: "r1" }, { type: "stream_start", turn_ref: "r1" }, { type: "stream_end", turn_ref: "r1" }], boss)).toMatchObject({ unprompted: false, working: null });
    });
  });

  it("shows a message the overseer sent on as it arrives, before its answer, once", () => {
    const author = { kind: "overseer" as const, id: "atlas", name: "Atlas" };
    const frame: ServerMessage = {
      type: "user_message",
      content: "Atlas asks: How is staging?",
      session_id: "s1",
      speakable: false,
      id: "h7",
      author,
    };
    const s = run([
      { type: "typing" },
      frame,
      frame,
      { type: "stream_start" },
      { type: "stream_delta", content: "Green." },
      { type: "stream_end" },
    ]);
    expect(s.messages.map((m) => [m.id, m.role, m.content])).toEqual([
      ["h7", "user", "Atlas asks: How is staging?"],
      [s.messages[1]!.id, "assistant", "Green."],
    ]);
    expect(s.messages[0]).toMatchObject({
      author,
      sentOn: true,
      status: "complete",
    });
    expect(
      finishedAnswers(emptyConversation(), s).map((m) => m.content),
    ).toEqual(["Green."]);
  });

  it("knows a turn whose prompt came live isn't one only the hub's copy shows", () => {
    const frame: ServerMessage = {
      type: "user_message",
      content: "Sam asks: Restart it.",
      id: "h8",
      author: { kind: "you", id: "you", name: "You" },
    };
    const told = run([{ type: "typing" }, frame]);
    expect(told).toMatchObject({
      unprompted: false,
      working: { step: "Thinking" },
    });
    expect(run([{ type: "stream_start" }], told).unprompted).toBe(false);
    // Before the turn is said to start, it starts it.
    const early = run([frame, { type: "typing" }]);
    expect(early.unprompted).toBe(false);
    expect(early.working).not.toBeNull();
  });

  it("puts a message sent on before an answer that started without it, and ignores one with nothing to say", () => {
    const s = run([
      { type: "stream_start" },
      { type: "stream_delta", content: "On it" },
      { type: "user_message", content: "Atlas asks: go", id: "h9" },
    ]);
    expect(s.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(s.messages[1]).toMatchObject({
      status: "streaming",
      content: "On it",
    });
    expect(
      run([{ type: "user_message", content: "  ", id: "h1" }]).messages,
    ).toEqual([]);
    // A hub that sends no id or author still shows it.
    expect(
      run([{ type: "user_message", content: "Atlas asks: go" }]).messages[0],
    ).toMatchObject({ role: "user", sentOn: true });
  });
});

const declared: ServerMessage = {
  type: "connected",
  session_id: "s1",
  features: ["desk.place", "desk.stream", "desk.deliveries"],
};
const stamp = (
  type: string,
  more: Partial<ServerMessage> = {},
): ServerMessage => ({ type, turn_ref: "t1", id: "r1", ...more });

describe("a Desk connection's turns", () => {
  it("ends the running calls of the turn that failed, never another's", () => {
    const running = [declared, stamp("stream_start"), stamp("tool_start", { content: "theme.propose: Moss" })];
    const callOf = (s: ConversationState) => s.messages.find((m) => m.tools.length > 0)!.tools[0]!;
    expect(callOf(run([...running, stamp("error", { content: "boom" })]))).toMatchObject({ done: true });
    expect(callOf(run([...running, stamp("error", { turn_ref: "t2", id: "r2", content: "busy" })]))).toMatchObject({ done: false });
  });

  it("folds a streamed answer into the draft of its turn, by ref", () => {
    const s = run([
      declared,
      stamp("typing"),
      stamp("stream_start"),
      stamp("stream_delta", { content: "Two " }),
      stamp("stream_delta", { content: "left." }),
    ]);
    expect(s.turns.t1).toMatchObject({
      ref: "t1",
      replyId: "r1",
      text: "Two left.",
      state: "live",
      acked: true,
    });
    expect(s.turns.t1!.working).toMatchObject({
      phase: "writing",
      step: "Writing",
    });
    const ended = run([stamp("stream_end"), stamp("turn_end")], s);
    expect(ended.turns.t1).toMatchObject({
      state: "ended",
      replyId: "r1",
      working: null,
    });
    expect(ended.working).toBeNull();
  });

  it("knows the message its answer will be from the first frame that names it, and a turn that saved nothing", () => {
    expect(run([declared, stamp("typing")]).turns.t1!.replyId).toBe("r1");
    expect(
      run([declared, stamp("tool_start", { content: "bash" })]).turns.t1!
        .replyId,
    ).toBe("r1");
    expect(
      run([declared, stamp("typing"), stamp("tool_end", { id: undefined })])
        .turns.t1!.replyId,
    ).toBe("r1");
    expect(
      run([declared, stamp("typing"), stamp("turn_end", { id: undefined })])
        .turns.t1!.replyId,
    ).toBeNull();
  });

  it("says what a turn waits on: thinking for so long, a tool, a rate limit counting down, a model switch", () => {
    const thinking = run([declared, stamp("typing")]).turns.t1!.working!;
    expect(statusOf(thinking, thinking.at + 1_000)).toBe("Thinking");
    expect(statusOf(thinking, thinking.at + 12_000)).toBe("Thinking · 12s");
    const tool = run([
      declared,
      stamp("tool_start", { content: "linear.search: open issues" }),
    ]).turns.t1!.working!;
    expect(statusOf(tool, tool.at)).toBe("linear.search — open issues");
    const limited = run([
      declared,
      stamp("typing"),
      stamp("rate_limited", { content: "rate-limited, retry #1 in 30s" }),
    ]).turns.t1!.working!;
    expect(statusOf(limited, limited.at + 4_000)).toBe(
      "Retrying (rate limited) · 26s",
    );
    const failover = run([
      declared,
      stamp("typing"),
      stamp("slow_model_failover", {
        content: "gpt-x produced nothing for 45s — switching model",
      }),
    ]);
    expect(failover.turns.t1!.working!.step).toBe(
      "Switching model (gpt-x was silent)",
    );
    expect(failover.working!.step).toBe("Switching model (gpt-x was silent)");
    const retry = run([
      declared,
      stamp("typing"),
      stamp("slow_model_retry", {
        content: "gpt-6.1-sol is slow to answer, trying again",
      }),
    ]);
    expect(retry.working!.step).toBe(
      "Trying again (gpt-6.1-sol is slow to answer)",
    );
  });

  it("picks a turn up again from its snapshot after a reconnect, without repeating what streamed", () => {
    const before = run([
      declared,
      stamp("stream_start"),
      stamp("stream_delta", { content: "Part one. " }),
    ]);
    const dropped = disconnected(before);
    expect(dropped.turns.t1!.state).toBe("stalled");
    const back = run(
      [
        declared,
        stamp("turn_snapshot", {
          status: "writing",
          since: "2026-10-30T10:00:00Z",
          text: "Part one. Part two. ",
        }),
        stamp("stream_delta", { content: "Part three." }),
      ],
      dropped,
    );
    expect(back.turns.t1).toMatchObject({
      state: "live",
      text: "Part one. Part two. Part three.",
    });
    expect(
      back.messages
        .filter((m) => m.role === "assistant")
        .map((m) => [m.id, m.content]),
    ).toEqual([["r1", "Part one. Part two. Part three."]]);
  });

  it("waits, connected, to hear whether its turns still run once the hub says its socket missed frames", () => {
    const before = { ...run([declared, stamp("stream_start"), stamp("stream_delta", { content: "Part one. " })]), connected: true };
    const caughtUp = reduce(before, { type: "resync", session_id: "s1" });
    expect(caughtUp).toEqual({ ...disconnected(before), connected: true, resyncs: 1 });
    expect(caughtUp.turns.t1!.state).toBe("stalled");
    expect(resynced(caughtUp).resyncs).toBe(2);
    const back = reduce(caughtUp, stamp("turn_snapshot", { status: "writing", since: "2026-10-30T10:00:00Z", text: "Part one. Part two. " }));
    expect(back.turns.t1).toMatchObject({ state: "live", text: "Part one. Part two. " });
  });

  it("keeps a turn's card as the hub last sent it, and what the turn came to once it ends", () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-07T10:00:00Z") });
    const card = {
      steps: [
        { tool: "coding.claude", detail: "Fix the build", age_ms: 2_000 },
      ],
      earlier: 2,
      earlier_ms: 9_000,
      usage: { input_tokens: 40_000, output_tokens: 2_000, cost_usd: 0.31 },
      quiet_ms: 500,
    };
    const live = run([
      declared,
      stamp("typing"),
      stamp("turn_progress", { progress: card }),
    ]);
    expect(live.turns.t1!.progress).toEqual({ card, at: Date.now() });
    expect(live.messages.filter((m) => m.role === "assistant")).toEqual([]);
    vi.advanceTimersByTime(65_000);
    const done = run(
      [
        stamp("stream_start"),
        stamp("stream_delta", { content: "Fixed." }),
        stamp("stream_end"),
        stamp("turn_end"),
      ],
      live,
    );
    expect(done.done).toEqual({
      r1: { ms: 65_000, steps: 3, tokens: 42_000, cost: 0.31 },
    });
    vi.useRealTimers();
  });

  it("takes a snapshot's card, and keeps no card nor totals from a hub that sends none", () => {
    const card = {
      steps: [],
      earlier: 0,
      earlier_ms: 0,
      resumes_in_ms: 30_000,
      quiet_ms: 1_000,
    };
    const back = run([
      declared,
      stamp("turn_snapshot", {
        status: "waiting",
        since: "2026-10-30T10:00:00Z",
        progress: card,
      }),
    ]);
    expect(back.turns.t1!.progress?.card).toEqual(card);
    const old = run([
      declared,
      stamp("typing"),
      stamp("tool_start", { content: "web.search" }),
      stamp("turn_end"),
    ]);
    expect(old.turns.t1!.progress).toBeUndefined();
    expect(old.done).toBeUndefined();
  });

  it("keeps one answer when the hub sends it whole after streaming it, by its id", () => {
    const s = run([
      declared,
      stamp("stream_start"),
      stamp("stream_delta", { content: "Done." }),
      stamp("stream_end"),
      stamp("message", { content: "Done." }),
      stamp("turn_end"),
    ]);
    expect(s.messages.map((m) => [m.id, m.content, m.status])).toEqual([
      ["r1", "Done.", "complete"],
    ]);
  });

  it("shows a delivery pushed while a turn runs without ending the turn", () => {
    const live = run([declared, stamp("typing")]);
    const s = reduce(live, {
      type: "message",
      content: "🔔 Reminder: stand-up",
      id: "d1",
    });
    expect(s.working).not.toBeNull();
    expect(s.messages.at(-1)).toMatchObject({
      id: "d1",
      content: "🔔 Reminder: stand-up",
      status: "complete",
    });
  });

  it("counts each delivery pushed outside a turn, for its cards to be read from the hub's copy", () => {
    const live = run([declared, stamp("typing")]);
    const card = { plan: { id: "p1", revision: 2 } };
    const s = reduce(reduce(live, { type: "message", content: "Suggested: start the fixes", id: "d1" }), {
      type: "message",
      content: "A plan to review",
      id: "d2",
      desk: card,
    });
    expect(s.pushed).toBe(2);
    expect(s.messages.at(-1)).toMatchObject({ id: "d2", desk: card });
    expect(reduce(s, stamp("stream_start")).pushed).toBe(2);
  });

  it("puts a turn's files on its answer and its draft", () => {
    const file = {
      filename: "chart.png",
      mime_type: "image/png",
      artifact_id: "art_1",
      size: 9,
      width: 2,
      height: 1,
    };
    const s = run([
      declared,
      stamp("typing"),
      stamp("image", { content: "the chart", attachments: [file] }),
      stamp("stream_start"),
      stamp("stream_delta", { content: "Here." }),
    ]);
    const shown = {
      artifact_id: "art_1",
      media_type: "image/png",
      filename: "chart.png",
      size: 9,
      width: 2,
      height: 1,
    };
    expect(s.turns.t1!.attachments).toEqual([shown]);
    expect(s.messages.filter((m) => m.role === "assistant")).toEqual([
      expect.objectContaining({
        id: "r1",
        content: "Here.",
        attachments: [shown],
      }),
    ]);
  });

  it("holds a permission prompt until it is answered or its turn ends", () => {
    const prompt = stamp("permission_prompt", {
      request_id: "q1",
      tool_name: "slack.send",
      content: 'Posts outside Desk, to slack #ops: "deploy done"',
      prompt_options: {
        allow_once: true,
        deny_once: true,
        allow_always: true,
        deny_always: true,
      },
    });
    const s = run([declared, stamp("typing"), prompt, prompt]);
    expect(s.prompts).toEqual([
      {
        requestId: "q1",
        tool: "slack.send",
        content: 'Posts outside Desk, to slack #ops: "deploy done"',
        options: prompt.prompt_options,
        turnRef: "t1",
      },
    ]);
    expect(reduce(s, stamp("turn_end")).prompts).toEqual([]);
  });

  it("counts a follow-up the hub took into the live turn, and says a busy refusal plainly", () => {
    expect(
      run([
        declared,
        { type: "injected", content: "Follow-up absorbed into active run" },
      ]).absorbed,
    ).toBe(1);
    const busy = run([declared, stamp("error", { content: "busy" })]);
    expect(busy.turns.t1).toMatchObject({ state: "failed", error: "busy" });
    expect(busy.messages.at(-1)!.content).toMatch(/still answering/);
  });
});

describe("sending on a Desk connection", () => {
  afterEach(() => vi.unstubAllGlobals());
  const hub: HubAccount = {
    id: "local",
    label: "Local",
    url: "http://127.0.0.1:9",
    local: true,
    revision: "t",
  };
  const turn: DeskTurn = {
    place: { kind: "dm" },
    speaker: { kind: "person" },
    hop: 0,
    context: [],
    spoken: true,
  };
  const open = async (connected: ServerMessage) => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const c = new Conversation(hub, "scout", () => {});
    const socket = FakeSocket.find("/ws", "scout")!;
    await new Promise((r) => setTimeout(r, 0));
    expect(c.send("too soon")).toBe(false);
    socket.receive(connected);
    return { c, socket };
  };

  it("ends the calls of a turn you stop", async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    let state = emptyConversation();
    const c = new Conversation(hub, "scout", (next) => (state = next));
    const socket = FakeSocket.find("/ws", "scout")!;
    await new Promise((r) => setTimeout(r, 0));
    socket.receive(declared);
    socket.receive({ type: "tool_start", content: "theme.propose: Moss" });
    c.cancel();
    expect(state.messages.at(-1)!.tools).toEqual([{ name: "theme.propose: Moss", done: true, startedAt: expect.any(Number), endedAt: expect.any(Number) }]);
  });

  it("takes a boss's own turn you stop as over: its next call starts a note of its own", async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    let state = emptyConversation();
    const c = new Conversation(hub, "scout", (next) => (state = next));
    const socket = FakeSocket.find("/ws", "scout")!;
    await new Promise((r) => setTimeout(r, 0));
    socket.receive(declared);
    c.endsOwnTurns(true);
    socket.receive({ type: "turn_alive" });
    socket.receive({ type: "tool_start", content: "theme.propose: Moss" });
    c.cancel();
    socket.receive({ type: "turn_alive" });
    socket.receive({ type: "tool_start", content: "theme.propose: Fern" });
    expect(state.messages.map((m) => m.tools.map((t) => t.name))).toEqual([["theme.propose: Moss"], ["theme.propose: Fern"]]);
  });

  it("sends the turn, a ref and that it answers approvals to a hub that takes them", async () => {
    const { c, socket } = await open(declared);
    const file = {
      artifact_id: "art_1",
      media_type: "application/pdf",
      filename: "q3.pdf",
      size: 9,
    };
    const sent = c.send("what's open?", {
      turn,
      legacy: "[old] what's open?",
      attachments: [file],
    });
    expect(sent && sent.turnRef).toMatch(/^[0-9a-f-]{36}$/);
    expect(socket.chats[0]).toMatchObject({
      content: "what's open?",
      desk: turn,
      turn_ref: sent && sent.turnRef,
      answers_approvals: true,
      attachments: [
        {
          filename: "q3.pdf",
          mime_type: "application/pdf",
          artifact_id: "art_1",
        },
      ],
    });
    expect(c.current.messages.at(-1)).toMatchObject({
      role: "user",
      attachments: [file],
    });
  });

  it("sends every message under an id of its own, Send now included, and keeps a room's", async () => {
    const { c, socket } = await open(declared);
    c.send("what was it called?", { turn });
    c.send("we talked about it", { turn });
    const [first, now] = socket.chats as { desk: { message: string } }[];
    expect(first!.desk.message).toMatch(/^[0-9a-f-]{36}$/);
    expect(now!.desk.message).toMatch(/^[0-9a-f-]{36}$/);
    expect(now!.desk.message).not.toBe(first!.desk.message);
    const said = c.current.messages.filter((m) => m.role === "user");
    expect(said.map((m) => m.clientId)).toEqual([
      first!.desk.message,
      now!.desk.message,
    ]);
    const ref = Object.values(c.current.turns)[0]!;
    expect(ref.clientId).toBe(first!.desk.message);
    // What a turn says is in reply to the message it was asked with.
    socket.receive(
      stamp("error", { turn_ref: ref.ref, content: "Agent error: boom" }),
    );
    expect(c.current.messages.at(-1)).toMatchObject({
      status: "error",
      replyTo: first!.desk.message,
    });

    const room = {
      ...turn,
      place: { kind: "room" as const, room: "r1", name: "Atlas" },
      message: "6f1c0000-0000-4000-8000-000000000001",
    };
    c.send("in the room", { turn: room });
    expect(
      (socket.chats.at(-1) as { desk: { message: string } }).desk.message,
    ).toBe(room.message);
  });

  it("sends an older hub today's frame, in the words it understands", async () => {
    const { c, socket } = await open({ type: "connected", session_id: "s1" });
    expect(
      c.send("what's open?", { turn, legacy: "[old] what's open?" }),
    ).toEqual({ turnRef: null });
    expect(socket.chats[0]).toEqual({
      type: "chat",
      content: "[old] what's open?",
      session_id: "s1",
      channel: "desk",
      agent_id: "scout",
    });
  });

  it("answers a prompt on the socket and stops showing it", async () => {
    const { c, socket } = await open(declared);
    socket.receive(
      stamp("permission_prompt", { request_id: "q1", content: "x" }),
    );
    expect(c.answer("q1", "allow_always")).toBe(true);
    expect(socket.sent.at(-1)).toEqual({
      type: "permission_response",
      request_id: "q1",
      choice: "allow_always",
    });
    expect(c.current.prompts).toEqual([]);
  });
});

// A turn's frames came faster than Desk could draw them, and each was
// drawn: typing froze while the boss was thinking.
describe("what a Desk connection is told of a turn's frames", () => {
  afterEach(() => vi.unstubAllGlobals());
  const hub: HubAccount = { id: "local", label: "Local", url: "http://127.0.0.1:9", local: true, revision: "t" };
  const opened = async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const told: ConversationState[] = [];
    const answers: string[] = [];
    const c = new Conversation(hub, "scout", (next) => told.push(next), "desk", (a) => answers.push(a));
    const socket = FakeSocket.find("/ws", "scout")!;
    await new Promise((r) => setTimeout(r, 0));
    socket.receive(declared);
    c.send("status?");
    socket.receive(stamp("typing"));
    return { c, socket, told, answers };
  };

  it("tells a turn's beats once a frame, all of them", async () => {
    const { c, socket, told } = await opened();
    socket.receive(stamp("tool_start", { content: "desk_sessions: read" }));
    const before = told.length;
    socket.receive(stamp("tool_end", { content: "desk_sessions (12ms, ok)" }));
    socket.receive(stamp("turn_progress", { progress: { steps: [], earlier: 1, earlier_ms: 12, quiet_ms: 0 } }));
    socket.receive(stamp("turn_alive"));
    socket.receive(stamp("tool_start", { content: "desk_sessions: read again" }));
    expect(told).toHaveLength(before);
    await new Promise((r) => setTimeout(r, FRAME_MS));
    expect(told).toHaveLength(before + 1);
    expect(told.at(-1)).toBe(c.current);
    expect(c.current.turns.t1?.progress?.card.earlier).toBe(1);
    expect(c.current.messages.at(-1)!.tools.map((t) => [t.name, t.done])).toEqual([
      ["desk_sessions: read", true],
      ["desk_sessions: read again", false],
    ]);
  });

  it("tells an answer as it ends at once, with the beats before it and what it said", async () => {
    const { socket, told, answers } = await opened();
    socket.receive(stamp("stream_start"));
    socket.receive(stamp("stream_delta", { content: "All " }));
    socket.receive(stamp("stream_delta", { content: "done." }));
    expect(told.at(-1)!.messages.at(-1)).toMatchObject({ content: "", status: "streaming" });
    socket.receive(stamp("stream_end"));
    expect(told.at(-1)!.messages.at(-1)).toMatchObject({ content: "All done.", status: "complete" });
    expect(answers).toEqual(["All done."]);
  });

  it("tells at once what Desk does itself, with the beats before it", async () => {
    const { c, socket, told } = await opened();
    socket.receive(stamp("tool_start", { content: "desk_sessions: read" }));
    socket.receive(stamp("tool_end", { content: "desk_sessions (12ms, ok)" }));
    c.cancel();
    expect(told.at(-1)).toBe(c.current);
    expect(c.current.messages.at(-1)!.tools[0]!.done).toBe(true);
  });

  it("tells nothing once closed", async () => {
    const { c, socket, told } = await opened();
    socket.receive(stamp("tool_start", { content: "desk_sessions: read" }));
    const before = told.length;
    socket.receive(stamp("tool_end", { content: "desk_sessions (12ms, ok)" }));
    c.close();
    await new Promise((r) => setTimeout(r, FRAME_MS));
    expect(told).toHaveLength(before);
  });
});
