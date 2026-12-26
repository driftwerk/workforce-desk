import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { boss, computer, nobody } from "../dev/data";
import { SharedHub } from "../dev/hub";
import { StubNative } from "../dev/native";
import type { TalkView } from "./native";
import type { Outbox, Outgoing } from "./outbox";

// Each loads the whole app anew.
vi.setConfig({ testTimeout: 20_000 });

const DESK = "mac/desk";

let native: StubNative;
let hub: SharedHub;
let stop: () => void;

const open = async (): Promise<void> => {
  vi.resetModules();
  const [{ App }, { listenToComputers, useComputers }, { followDesks }, { listenToWorkspaces }] = await Promise.all([
    import("./App"),
    import("./computers"),
    import("./live"),
    import("./workspaces"),
  ]);
  stop = followDesks();
  await Promise.all([listenToComputers(), listenToWorkspaces()]);
  await vi.waitFor(() => expect(useComputers.getState().list).toBeTruthy());
  await act(async () => void render(<App />));
  fireEvent.click(within(await screen.findByRole("navigation")).getByRole("button", { name: /Chat/ }));
  await screen.findByRole("textbox");
};
const close = (): void => {
  cleanup();
  stop();
};
const reopen = async (): Promise<void> => {
  close();
  await open();
};

const chat = () => import("./chat");
const start = async (key = DESK) => {
  const { startTalking } = await chat();
  return act(() => startTalking(key));
};
/** Holds up the next conversation until what it gives is called. */
const heldUp = (): (() => void) => {
  let begin = (): void => undefined;
  native.opensTalk = new Promise((resolve) => (begin = resolve));
  return () => begin();
};
const goesOn = (change: Partial<TalkView>) =>
  act(async () => {
    native.talks(change);
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
const write = (text: string): void => {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
};
const said = () => native.asked.filter((a) => a.path.endsWith("/say")).map((a) => (a.body as { text: string }).text);
const kept = () => JSON.parse(native.saved.get("mac/outbox") ?? "[]") as Outbox;
const texts = (box: Outbox) => box.map((m) => [m.text, m.state]);
const log = () => within(screen.getByRole("log"));
const message = (text: string, change: Partial<Outgoing> = {}): Outgoing => ({
  id: crypto.randomUUID(),
  agent: "desk",
  text,
  at: new Date().toISOString(),
  state: "waiting",
  tried: false,
  after: null,
  ...change,
});
const later = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  native = new StubNative().install();
  hub = new SharedHub({ sam: { ...nobody(), bosses: [boss()] } });
  native.add(computer("mac"), hub.as("sam"));
});
afterEach(() => {
  close();
  vi.unstubAllGlobals();
});

it("hands what waits to the spoken conversation, and sends what that leaves", async () => {
  await open();
  act(() => native.set("mac", { link: "offline" }));
  write("Before");
  await waitFor(() => expect(texts(kept())).toEqual([["Before", "waiting"]]));
  expect(await start()).toEqual([]);
  expect(texts(native.talk!.messages)).toEqual([["Before", "waiting"]]);
  act(() => native.set("mac", { link: "online" }));
  await later();
  expect(said()).toEqual([]);
  expect(log().getByText("Before")).toBeDefined();
  await goesOn({ phase: "ended", why: "asked" });
  await waitFor(() => expect(said()).toEqual(["Before"]));
  await waitFor(() => expect(kept()).toEqual([]));
});

it("has the spoken conversation send what is typed in it", async () => {
  await open();
  await start();
  write("Typed");
  await waitFor(() => expect(texts(native.talk!.messages)).toEqual([["Typed", "waiting"]]));
  expect(log().getAllByText("Typed")).toHaveLength(1);
  await goesOn({ messages: native.talk!.messages.map((m) => ({ ...m, state: "kept", tried: true })) });
  await goesOn({ phase: "ended", why: "asked" });
  await later();
  expect(said()).toEqual([]);
});

it("sends itself what is typed as the conversation ends", async () => {
  await open();
  await start();
  native.talk = { ...native.talk!, phase: "ended", why: "idle" };
  write("Just too late");
  await later();
  expect(said()).toEqual([]);
  await goesOn({});
  await waitFor(() => expect(said()).toEqual(["Just too late"]));
});

it("hands over what is typed before the conversation has begun", async () => {
  await open();
  const begin = heldUp();
  const { startTalking } = await chat();
  const begun = startTalking(DESK);
  await later();
  write("At once");
  await later();
  begin();
  await act(async () => void (await begun));
  await waitFor(() => expect(texts(native.talk!.messages)).toEqual([["At once", "waiting"]]));
  await later();
  expect(said()).toEqual([]);
});

it("loses nothing when a second conversation can’t begin", async () => {
  await open();
  await start();
  await goesOn({ messages: [message("Settled", { state: "kept", tried: true })] });
  await goesOn({ phase: "ended", why: "asked", messages: [] });
  act(() => native.set("mac", { link: "offline" }));
  write("Before");
  await screen.findByText("Before");
  const begin = heldUp();
  native.missing = [{ id: "ears", bytes: 5 }];
  const { startTalking } = await chat();
  const begun = startTalking(DESK);
  await later();
  write("Meanwhile");
  await later();
  begin();
  await act(async () => void (await begun));
  await waitFor(() => expect(texts(kept())).toEqual([["Before", "waiting"], ["Meanwhile", "waiting"]]));
});

it("begins anew the moment the last is over", async () => {
  await open();
  await start();
  const [{ startTalking }, { useSpoken }] = await Promise.all([chat(), import("./spoken")]);
  const again = new Promise<unknown>((resolve) => {
    const stops = useSpoken.subscribe(({ view }) => {
      if (view?.phase !== "ended") return;
      stops();
      resolve(startTalking(DESK));
    });
  });
  await goesOn({ phase: "ended", why: "asked", messages: [message("Left")] });
  await act(async () => expect(await again).toEqual([]));
  expect(native.talk!.phase).toBe("starting");
  expect(texts(native.talk!.messages)).toEqual([["Left", "refused"]]);
});

it("keeps its messages when a speech model is missing", async () => {
  await open();
  act(() => native.set("mac", { link: "offline" }));
  write("Before");
  await screen.findByText("Before");
  native.missing = [{ id: "ears", bytes: 5 }];
  expect(await start()).toEqual([{ id: "ears", bytes: 5 }]);
  act(() => native.set("mac", { link: "online" }));
  await waitFor(() => expect(said()).toEqual(["Before"]));
});

it("says why it can’t begin, and keeps its messages", async () => {
  await open();
  act(() => native.set("mac", { link: "offline" }));
  write("Before");
  await screen.findByText("Before");
  await start();
  await goesOn({ agent: "juno", messages: [] });
  await expect(start("mac/robin")).rejects.toMatchObject({ code: "another", message: expect.stringContaining("You’re talking with someone else") });
});

it("leaves a message on its way to the conversation, whatever is heard of it later", async () => {
  await open();
  let answers: (reply: { status: number; body: unknown }) => void = () => undefined;
  const { fetch } = native.hubs.get("mac")!;
  native.hubs.get("mac")!.fetch = (method, path, body) => (path.endsWith("/say") ? new Promise((resolve) => (answers = resolve)) : fetch(method, path, body));
  write("On its way");
  await waitFor(() => expect(said()).toEqual(["On its way"]));
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { startTalking } = await chat();
  await act(async () => {
    const begun = startTalking(DESK);
    await vi.advanceTimersByTimeAsync(5_100);
    await begun;
  });
  vi.useRealTimers();
  expect(texts(native.talk!.messages)).toEqual([["On its way", "sending"]]);
  await act(async () => answers({ status: 403, body: { error: "No.", code: "phone_not_allowed" } }));
  await later();
  expect(texts(kept())).toEqual([["On its way", "sending"]]);
  expect(screen.queryByText("Not sent: No.")).toBeNull();
});

it("sends nothing of a conversation that goes on when the page opens, and nothing said aloud once it is over", async () => {
  await open();
  await start();
  await goesOn({ messages: [message("Said aloud")] });
  await reopen();
  expect(await log().findByText("Said aloud")).toBeDefined();
  await later();
  expect(said()).toEqual([]);
  await goesOn({ phase: "ended", why: "asked" });
  await later();
  expect(said()).toEqual([]);
  expect(texts(kept())).toEqual([["Said aloud", "refused"]]);
  expect(log().getByRole("button", { name: "Try again" })).toBeDefined();
});

it("takes back what one that ended without the page left", async () => {
  await open();
  await start();
  close();
  native.talks({ phase: "ended", why: "idle", messages: [message("Left", { state: "unsure", tried: true }), message("Behind it")] });
  await open();
  expect(await log().findByText("Left")).toBeDefined();
  await later();
  expect(said()).toEqual([]);
  expect(log().getByRole("button", { name: "Send again" })).toBeDefined();
  expect(log().getByRole("button", { name: "Leave it" })).toBeDefined();
  expect(texts(kept())).toEqual([["Left", "unsure"], ["Behind it", "refused"]]);
});

it("offers to send what was refused again, but not to let go of it, while it goes on", async () => {
  await open();
  await start();
  const refused = message("No good", { state: "refused", why: "No." });
  await goesOn({ messages: [refused] });
  const again = log().getByRole("button", { name: "Try again" });
  expect(log().queryByRole("button", { name: "Don’t send" })).toBeNull();
  await act(async () => void fireEvent.click(again));
  await waitFor(() => expect(texts(native.talk!.messages)).toEqual([["No good", "waiting"]]));
  expect(native.talk!.messages[0]!.id).toBe(refused.id);
  expect(said()).toEqual([]);
});

it("doesn’t show twice what the agent’s conversation already has", async () => {
  await open();
  await start();
  const one = message("Once", { state: "kept", tried: true });
  await goesOn({ messages: [one] });
  expect(log().getAllByText("Once")).toHaveLength(1);
  const { readChat } = await chat();
  hub.people.sam!.messages.push({ id: "row", from: "user", text: "Once", at: one.at, client_id: `phone:${one.id}` });
  await act(() => readChat(DESK));
  await goesOn({ heard: { text: "And", isFinal: false } });
  expect(log().getAllByText("Once")).toHaveLength(1);
});

it("stops the agent by way of the conversation", async () => {
  await open();
  await start();
  const { stopAgent } = await chat();
  await act(async () => expect(await stopAgent(DESK)).toBe("asked"));
  expect(native.talkAsked).toEqual(["talk_interrupt"]);
});

it("stops the agent itself once a conversation that was just ending is over", async () => {
  await open();
  await start();
  native.talkCloses = true;
  const { stopAgent } = await chat();
  await act(async () => {
    const stopped = stopAgent(DESK);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(native.asked.some((a) => a.path.endsWith("/stop"))).toBe(false);
    native.talks({ phase: "ended", why: "asked" });
    expect(await stopped).not.toBeNull();
  });
  expect(native.talkAsked).toEqual([]);
  expect(native.asked.some((a) => a.path.endsWith("/stop"))).toBe(true);
});

it("sends nothing by itself of what it can’t read back, and says so", async () => {
  await open();
  await start();
  write("Typed");
  await waitFor(() => expect(texts(native.talk!.messages)).toEqual([["Typed", "waiting"]]));
  native.hidesSaved = true;
  await goesOn({ phase: "ended", why: "asked" });
  await later();
  expect(said()).toEqual([]);
  expect(screen.getByText(/couldn’t be read back/)).toBeDefined();
  expect(log().getByRole("button", { name: "Try again" })).toBeDefined();
});

it("listens from the first as it is asked to, and says by a code why it can’t begin", async () => {
  await open();
  const { startTalking } = await chat();
  await act(() => startTalking(DESK, "held"));
  expect(native.talk!.listens).toBe("held");
  native.talk = { ...native.talk!, agent: "robin", phase: "ended" };
  await goesOn({});
  native.talk = { ...native.talk!, phase: "listening" };
  await expect(startTalking(DESK)).rejects.toMatchObject({ code: "another", message: "Another conversation is going on." });
});

it("begun again, listens from then on as it is asked to", async () => {
  await open();
  await start();
  const { startTalking } = await chat();
  await act(() => startTalking(DESK));
  expect(native.talkHears).toEqual([]);
  await act(() => startTalking(DESK, "held"));
  expect(native.talkHears).toEqual([[{ at: 1, what: "listen", how: "held" }]]);
});

it("listens as was asked for last, while it was still beginning", async () => {
  await open();
  const begin = heldUp();
  const { startTalking } = await chat();
  const begun = startTalking(DESK, "open");
  await later();
  expect(await startTalking(DESK, "held")).toEqual([]);
  begin();
  await act(async () => void (await begun));
  expect(native.talkHears.at(-1)).toEqual([{ at: 1, what: "listen", how: "held" }]);
});

it("asks again for all that wasn’t answered, so that no answer has to be waited for", async () => {
  await open();
  await start();
  const { holdToTalk, muteTalk } = await import("./native");
  const last = () => native.talkHears.at(-1);
  await Promise.all([muteTalk(false), holdToTalk(true, false)]);
  const unmutes = { at: 1, what: "mute", on: false };
  const presses = (at: number) => ({ at, what: "hold", on: true, drops: false });
  expect(native.talkHears).toEqual([[unmutes], [unmutes, presses(2)]]);
  native.talkCloses = true;
  await expect(holdToTalk(false, true)).rejects.toBeDefined();
  await expect(holdToTalk(true, false)).rejects.toBeDefined();
  native.talkCloses = false;
  await holdToTalk(false, false);
  const drops = { at: 3, what: "hold", on: false, drops: true };
  expect(last()).toEqual([drops, presses(4), { at: 5, what: "hold", on: false, drops: false }]);
  native.talkCloses = true;
  await expect(holdToTalk(true, false)).rejects.toBeDefined();
  await goesOn({ phase: "ended", why: "asked" });
  await start();
  await muteTalk(true);
  expect(last()).toEqual([{ at: 7, what: "mute", on: true }]);
});

it("doesn’t stop an agent whose messages aren’t given back, and says so", async () => {
  await open();
  await start();
  native.talkCloses = true;
  const { stopAgent } = await chat();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await act(async () => {
    const stopped = stopAgent(DESK);
    await vi.advanceTimersByTimeAsync(10_100);
    expect(await stopped).toBeNull();
  });
  vi.useRealTimers();
  expect(native.asked.some((a) => a.path.endsWith("/stop"))).toBe(false);
  expect(screen.getByText(/isn’t connected to it just now/)).toBeDefined();
});

it("sends nothing by itself of what was typed too late for one it can’t read back", async () => {
  await open();
  await start();
  native.hidesSaved = true;
  native.talkCloses = true;
  write("Too late");
  await later();
  await goesOn({ phase: "ended", why: "idle", messages: [] });
  await later();
  expect(said()).toEqual([]);
  expect(screen.getByText(/couldn’t be read back/)).toBeDefined();
});

it("begins another once the last has given back its messages", async () => {
  await open();
  await start();
  await goesOn({ messages: [message("Left")] });
  native.set("mac", { link: "offline" });
  native.talks({ phase: "ended", why: "asked" });
  await later();
  await start();
  expect(texts(native.talk!.messages)).toEqual([["Left", "refused"]]);
  expect(native.talk!.phase).toBe("starting");
  await later();
  expect(said()).toEqual([]);
});

it("sends what was stopped anew, in place of what was stopped", async () => {
  await open();
  await start();
  const stopped = message("Never mind", { state: "stopped", tried: true });
  await goesOn({ messages: [stopped] });
  await act(async () => void fireEvent.click(log().getByRole("button", { name: "Send again" })));
  await waitFor(() => expect(native.talk!.messages).toHaveLength(2));
  expect(native.talk!.messages[1]!.id).not.toBe(stopped.id);
  await later();
  expect(log().getAllByText("Never mind")).toHaveLength(1);
});

it("lets go of a conversation whose computer the person let go of", async () => {
  native.add(computer("two"), new SharedHub({ sam: { ...nobody(), bosses: [boss()] } }).as("sam"));
  await open();
  await start();
  const { removeComputer } = await import("./native");
  await act(() => removeComputer("mac"));
  await later();
  expect(await start("two/desk")).toEqual([]);
  expect(native.talk!.place).toBe("two");
});

it("lets go of one whose computer was let go of while no page was there", async () => {
  await open();
  await start();
  close();
  native.add(computer("two"), new SharedHub({ sam: { ...nobody(), bosses: [boss()] } }).as("sam"));
  native.computers = native.computers.filter((c) => c.id !== "mac");
  native.talk = { ...native.talk!, phase: "ended", why: "removed", messages: [] };
  await open();
  expect(await start("two/desk")).toEqual([]);
  expect(native.talk!.place).toBe("two");
});
