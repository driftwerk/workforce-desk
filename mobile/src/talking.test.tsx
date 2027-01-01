import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DecideRef } from "../../src/hub/types";
import { boss, computer, item, need, nobody, speech, withLanguages, workspace } from "../dev/data";
import { SharedHub } from "../dev/hub";
import { StubNative } from "../dev/native";
import { RemoteHub } from "../dev/remote";
import type { TalkEnd, TalkLack, TalkPause, TalkRefusal, TalkView } from "./native";
import type { Outgoing } from "./outbox";

vi.setConfig({ testTimeout: 20_000 });

let native: StubNative;
let hub: SharedHub;
let stop: () => void;

type Invoke = (cmd: string, args: Record<string, unknown>, options: unknown) => Promise<unknown>;
/** Has `how` answer the page's command `name` in place of the native side,
 *  which `really` does it. */
const answers = (name: string, how: (really: () => Promise<unknown>, args: Record<string, unknown>) => Promise<unknown>): void => {
  const inside = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } }).__TAURI_INTERNALS__;
  const invoke = inside.invoke.bind(inside);
  inside.invoke = (cmd, args, options) => (cmd === name ? how(() => invoke(cmd, args, options), args) : invoke(cmd, args, options));
};
const never = new Promise<never>(() => undefined);

/** Time passes only as a test says so, or while it waits for something. */
const later = (ms = 30) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Resolves as `promise` does, with the time that takes. */
const settled = async <T,>(promise: Promise<T>): Promise<T> => {
  let isSettled = false;
  const settles = (): void => void (isSettled = true);
  promise.then(settles, settles);
  while (!isSettled) await vi.advanceTimersByTimeAsync(1);
  return promise;
};

const open = async (): Promise<void> => {
  vi.resetModules();
  const [{ App }, { listenToComputers, useComputers }, { followDesks }, { listenToWorkspaces }, { listenToModels }, { listenToTalk }] = await Promise.all([
    import("./App"),
    import("./computers"),
    import("./live"),
    import("./workspaces"),
    import("./speech"),
    import("./talking"),
  ]);
  stop = followDesks();
  await settled(Promise.all([listenToComputers(), listenToWorkspaces(), listenToModels()]));
  await vi.waitFor(() => expect(useComputers.getState().list).toBeTruthy());
  await settled(listenToTalk());
  await act(async () => void render(<App />));
};
const reopen = async (): Promise<void> => {
  cleanup();
  stop();
  await open();
};

const over = () => within(document.querySelector<HTMLElement>(".over")!);
/** What can be pressed on the screen in front. */
const button = (name: string | RegExp) => (document.querySelector(".over") ? over() : screen).getByRole("button", { name });
const press = (name: string | RegExp): boolean => fireEvent.click(button(name));
const stage = () => document.querySelector(".talk-stage")!;
const stand = () => stage().getAttribute("data-stand");
const label = () => document.querySelector(".talk-stand")!.textContent;
const microphone = () => document.querySelector(".talk-microphone")!.textContent;
const spokenUp = () => over().getAllByRole("status").map((s) => s.textContent).join("");
const bar = () => screen.queryByRole("complementary", { name: "Your conversation" });
const started = () => native.talksStarted;
const goesOn = (change: Partial<TalkView>) =>
  act(async () => {
    native.talks(change);
    await vi.advanceTimersByTimeAsync(5);
  });

const toChat = async (): Promise<void> => {
  fireEvent.click(within(await screen.findByRole("navigation")).getByRole("button", { name: /Chat/ }));
  await screen.findByRole("textbox");
};
/** Talks with the computer's boss, from its chat. */
const talks = async (change: Partial<TalkView> = { phase: "listening", microphone: "on" }): Promise<void> => {
  await toChat();
  press("Talk with Desk");
  await waitFor(() => expect(native.talk?.phase).toBe("starting"));
  await goesOn(change);
};
const message = (text: string, change: Partial<Outgoing> = {}): Outgoing => ({ id: text, agent: "desk", text, at: new Date().toISOString(), state: "refused", tried: true, after: null, ...change });

beforeEach(async () => {
  // Each has a clock of its own: what a page of one before it still waits for never comes.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "Date", "performance"] });
  // By this the testing library knows whose clock it is.
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
  localStorage.clear();
  localStorage.setItem("talk-known", "1");
  localStorage.setItem("talk-openai-known", "1");
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  native = new StubNative().install();
  native.speech = speech(3, { type: "ready" });
  hub = new SharedHub({ sam: { ...nobody(), bosses: [boss(), boss({ agent: "juno", name: "Juno", scope: { kind: "group", group: "web" } as never })] } });
  native.add(computer("mac"), hub.as("sam"));
  vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(() => performance.now());
});
afterEach(() => {
  cleanup();
  stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("beginning to talk", () => {
  it("is one tap from an agent’s chat, and once for two", async () => {
    await open();
    await toChat();
    const talk = button("Talk with Desk");
    fireEvent.click(talk);
    fireEvent.click(talk);
    expect(await screen.findByRole("heading", { name: "Talking with Desk" })).toBeDefined();
    await later();
    expect(started()).toBe(1);
    expect([label(), microphone()]).toEqual(["Starting…", "Microphone off"]);
    await goesOn({ microphone: "on" });
    expect([label(), microphone()]).toEqual(["Almost ready…", "Microphone on"]);
    await goesOn({ phase: "listening" });
    expect([label(), microphone()]).toEqual(["Listening", "Microphone on"]);
  });

  it("is one tap from the agents too, which chooses that one", async () => {
    await open();
    await toChat();
    press(/^Choose an agent/);
    fireEvent.click(await over().findByRole("button", { name: "Talk with Juno" }));
    await waitFor(() => expect(native.talk?.agent).toBe("juno"));
    press("Chat");
    expect(await screen.findByRole("textbox", { name: /Juno/ })).toBeDefined();
  });

  it("has the voice fetched first, by a tap", async () => {
    native.speech = speech(0, { type: "missing" });
    await open();
    await toChat();
    press("Talk with Desk");
    expect(await screen.findByText(/Desk needs to fetch its voice first/)).toBeDefined();
    expect(native.fetched).toEqual([]);
    press(/^Fetch/);
    await waitFor(() => expect(native.fetched).toHaveLength(1));
    await act(async () => native.setSpeech({}, { step: { type: "ready" } }));
    fireEvent.click(await screen.findByRole("button", { name: "Start talking" }));
    await waitFor(() => expect(started()).toBe(1));
  });

  it("has the voice fetched where only the native side knows that it’s missing", async () => {
    await open();
    await toChat();
    native.missing = [{ id: "ears", bytes: 5 }];
    press("Talk with Desk");
    expect(await screen.findByRole("button", { name: /^Fetch/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Start talking" })).toBeNull();
  });

  it("says what the microphone is for once, before the iPhone asks", async () => {
    localStorage.clear();
    await open();
    await toChat();
    press("Talk with Desk");
    expect(await screen.findByText(/only the words are sent/)).toBeDefined();
    await later();
    expect(started()).toBe(0);
    press("Start talking");
    await waitFor(() => expect(started()).toBe(1));
    await goesOn({ microphone: "on", phase: "listening" });
    press("End");
    await screen.findByText("You ended it");
    press("Back");
    press("Talk with Desk");
    await waitFor(() => expect(started()).toBe(2));
  });

  it.each<[TalkRefusal["code"], string, string]>([
    ["noSound", "The microphone didn’t start", "Try again"],
    ["noSuch", "Desk is no longer there", "Choose an agent"],
    ["another", "Another conversation is still going on", "End that, and talk with Desk"],
  ])("says why it couldn’t (%s), and what to do", async (code, title, does) => {
    await open();
    await toChat();
    native.refuses = code;
    press("Talk with Desk");
    expect(await screen.findByRole("heading", { name: title })).toBeDefined();
    expect(button(does)).toBeDefined();
    expect(document.querySelector(".talk-stage")).toBeNull();
  });

  it("says that it didn’t start for a reason this page doesn’t know, and tries again", async () => {
    await open();
    await toChat();
    native.refuses = "whatever" as never;
    press("Talk with Desk");
    expect(await screen.findByRole("heading", { name: "It didn’t start" })).toBeDefined();
    native.refuses = null;
    press("Try again");
    await waitFor(() => expect(native.talk?.phase).toBe("starting"));
  });

  it.each([
    ["updateDesk", /is too old/],
    ["asleep", /is asleep or off/],
    ["refused", /isn’t accepting this phone/],
    ["offline", /You’re offline/],
  ] as const)("says what keeps the phone from the computer (%s), and goes on once it’s back", async (link, words) => {
    await open();
    await toChat();
    act(() => native.set("mac", { link }));
    await screen.findByText(words);
    press("Talk with Desk");
    expect(await screen.findByRole("heading", { name: "You can’t talk with Desk just now" })).toBeDefined();
    expect(over().getByText(words)).toBeDefined();
    expect(started()).toBe(0);
    act(() => native.set("mac", { link: "online" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start talking" }));
    await waitFor(() => expect(started()).toBe(1));
  });

  it("waits for the last one to close", async () => {
    await open();
    await talks();
    let closes = (): void => undefined;
    native.closesTalk = new Promise((resolve) => (closes = resolve));
    press("End");
    await waitFor(() => expect(label()).toBe("Ending…"));
    expect(microphone()).toBe("Microphone off");
    press("Back, and keep talking");
    press("Back to talking with Desk");
    await later();
    expect(started()).toBe(1);
    await act(async () => closes());
    await waitFor(() => expect(started()).toBe(2));
  });

  it("tries again while the native side says that the last isn’t over", async () => {
    await open();
    await toChat();
    native.refuses = "notOver";
    press("Talk with Desk");
    await later(100);
    expect(label()).toBe("Starting…");
    native.refuses = null;
    await waitFor(() => expect(native.talk?.phase).toBe("starting"), { timeout: 2_000 });
  });

  it("says so when the last one takes too long to close", async () => {
    await open();
    await toChat();
    native.refuses = "notOver";
    press("Talk with Desk");
    await waitFor(() => expect(started()).toBe(1));
    const late = Date.now() + 9_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(late);
    expect(await screen.findByRole("heading", { name: "The last conversation is still closing" })).toBeDefined();
    expect(button("Try again")).toBeDefined();
    clock.mockRestore();
  });

  it("ends one that was called off as it began, and begins anew when asked at once", async () => {
    await open();
    await toChat();
    let begins = (): void => undefined;
    native.opensTalk = new Promise((resolve) => (begins = resolve));
    press("Talk with Desk");
    await waitFor(() => expect(started()).toBe(1));
    press("End");
    expect(document.querySelector(".talking")).toBeNull();
    press("Back to talking with Desk");
    await act(async () => begins());
    await waitFor(() => expect(started()).toBe(2));
    await waitFor(() => expect(native.talk?.phase).toBe("starting"));
  });

  it("tells of no failure when it was ended before the native side heard of it, gives back what was typed, and can begin again", async () => {
    await open();
    await toChat();
    let begins = 0;
    let refuses = (): void => undefined;
    const isEnded = { code: "ended", words: "This conversation was ended before it began.", missing: [] };
    answers("talk_start", (really) => (++begins === 1 ? new Promise((_, no) => (refuses = () => no(isEnded))) : really()));
    press("Talk with Desk");
    await waitFor(() => expect(begins).toBe(1));
    press("Chat");
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Typed" } });
    press("Send");
    const said = () => native.asked.filter((a) => a.path.endsWith("/say")).map((a) => (a.body as { text: string }).text);
    await later();
    expect(said()).toEqual([]);
    press("Back to talking with Desk");
    await act(async () => refuses());
    const start = await over().findByRole("button", { name: "Start talking" });
    expect(over().queryByText(/didn’t|still closing/)).toBeNull();
    await waitFor(() => expect(said()).toEqual(["Typed"]));
    fireEvent.click(start);
    await waitFor(() => expect(native.talk).toMatchObject({ agent: "desk", phase: "starting" }));
  });

  it("asks before it ends one with another agent", async () => {
    await open();
    await talks();
    press("Back, and keep talking");
    press(/^Choose an agent/);
    fireEvent.click(await over().findByRole("button", { name: "Talk with Juno" }));
    expect(await screen.findByRole("heading", { name: "You’re talking with Desk" })).toBeDefined();
    await later();
    expect(native.talk).toMatchObject({ agent: "desk", phase: "listening" });
    press("End that, and talk with Juno");
    await waitFor(() => expect(native.talk).toMatchObject({ agent: "juno", phase: "starting" }));
  });
});

describe("what the native side doesn’t say", () => {
  it("never begins once the person ended it, though it waited for a message on its way", async () => {
    await open();
    await toChat();
    let goes = (): void => undefined;
    const sent = new Promise<void>((resolve) => (goes = resolve));
    const mac = native.hubs.get("mac")!;
    const { fetch } = mac;
    mac.fetch = async (method, path, body) => {
      if (path.endsWith("/say")) await sent;
      return fetch(method, path, body);
    };
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Typed" } });
    press("Send");
    await later();
    press("Talk with Desk");
    await later();
    expect([label(), microphone()]).toEqual(["Starting…", "Microphone off"]);
    press("End");
    await act(async () => goes());
    await later(100);
    expect(started()).toBe(0);
    expect(bar()).toBeNull();
  });

  it("begins nothing while it can’t follow it, and is back in one once it can", async () => {
    await open();
    await talks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let isDeaf = true;
    answers("talk_follow", (really) => (isDeaf ? Promise.reject(new Error("no")) : really()));
    cleanup();
    stop();
    vi.resetModules();
    const { startTalking } = await import("./chat");
    const { listenToTalk } = await import("./talking");
    const { useSpoken, runningIn } = await import("./spoken");
    await expect(settled(startTalking("mac/desk"))).rejects.toThrow("it isn’t known what goes on");
    expect(started()).toBe(1);
    const listening = listenToTalk();
    await later();
    isDeaf = false;
    await act(() => settled(listening));
    expect(runningIn(useSpoken.getState())).toBe("mac/desk");
  });

  it("says that the microphone may be on until something is heard", async () => {
    await open();
    await toChat();
    native.opensTalk = never;
    press("Talk with Desk");
    await waitFor(() => expect(started()).toBe(1));
    expect(microphone()).toBe("The microphone may be on");
    press("Chat");
    expect(bar()!.textContent).toContain("The microphone may be on");
  });

  it("has begun though how it listens was never answered", async () => {
    await open();
    const { startTalking } = await import("./chat");
    let goes = (): void => undefined;
    native.opensTalk = new Promise((resolve) => (goes = resolve));
    answers("talk_asks", (really) => really().then(() => never));
    const begun = startTalking("mac/desk", "open");
    await waitFor(() => expect(started()).toBe(1));
    await settled(startTalking("mac/desk", "held"));
    await act(async () => goes());
    expect(await settled(begun)).toEqual([]);
    expect(native.talk!.listens).toBe("held");
    expect(await settled(startTalking("mac/desk", "open"))).toEqual([]);
    expect(native.talk!.listens).toBe("open");
  });

  it("goes by what it hears of one whose beginning was never answered", async () => {
    await open();
    await toChat();
    answers("talk_start", (really) => really().then(() => never));
    press("Talk with Desk");
    await waitFor(() => expect(native.talk?.phase).toBe("starting"));
    await goesOn({ phase: "listening", microphone: "on" });
    expect(label()).toBe("Listening");
    press("End");
    await screen.findByText("You ended it");
    press("Talk again");
    await waitFor(() => expect(started()).toBe(2));
  });

  describe("once a beginning went unanswered for long", () => {
    let ended = 0;
    const waits = async (): Promise<void> => {
      ended = 0;
      answers("talk_end", (really) => (ended++, really()));
      press("Talk with Desk");
      await later(10_500);
    };

    it("says that it didn’t start where there is none, ends nothing, and can begin again", async () => {
      await open();
      await toChat();
      let isLost = true;
      answers("talk_start", (really) => (isLost ? never : really()));
      await waits();
      expect(await screen.findByRole("heading", { name: "It didn’t start" })).toBeDefined();
      expect(ended).toBe(0);
      isLost = false;
      press("Try again");
      await waitFor(() => expect(native.talk?.phase).toBe("starting"));
    });

    it("doesn’t take the one before for it", async () => {
      await open();
      await talks();
      press("End");
      await screen.findByText("You ended it");
      press("Open the chat");
      answers("talk_start", () => never);
      await waits();
      expect(await screen.findByRole("heading", { name: "It didn’t start" })).toBeDefined();
    });

    it.each<[string, Partial<TalkView>, () => Promise<unknown>]>([
      ["goes on with one that runs", { phase: "listening", microphone: "on" }, () => waitFor(() => expect([label(), microphone()]).toEqual(["Listening", "Microphone on"]))],
      ["says why one ended that ran", { phase: "ended", microphone: "off", why: "lost" }, () => screen.findByRole("heading", { name: "The connection was lost" })],
    ])("%s, though nothing was heard of it", async (_, change, isShown) => {
      await open();
      await toChat();
      answers("talk_start", async (really) => {
        Object.assign(native, { talkFollower: null });
        await really();
        native.talks(change);
        return never;
      });
      await waits();
      await isShown();
      expect(ended).toBe(0);
    });

    it("keeps saying that the microphone may be on, with a way to end it, until that is known", async () => {
      await open();
      await toChat();
      let isDeaf = true;
      answers("talk_start", () => never);
      answers("talk_follow", (really) => (isDeaf ? never : really()));
      await waits();
      await later(20_000);
      expect(microphone()).toBe("The microphone may be on");
      expect(button("End")).toBeDefined();
      press("Chat");
      expect(bar()!.textContent).toContain("The microphone may be on");
      expect(within(bar()!).getByRole("button", { name: "End" })).toBeDefined();
      const { useSpoken } = await import("./spoken");
      expect(useSpoken.getState().taken).toBe("mac/desk");
      expect(ended).toBe(0);
      isDeaf = false;
      await later(8_000);
      expect(within(bar()!).getByText("Your talk with Desk didn’t begin")).toBeDefined();
      expect(useSpoken.getState().taken).toBeNull();
    });

    describe("with words typed meanwhile", () => {
      const kept = () => (JSON.parse(native.saved.get("mac/outbox") ?? "[]") as Outgoing[]).map((m) => m.text);
      const said = () => native.asked.filter((a) => a.path.endsWith("/say")).map((a) => (a.body as { text: string }).text);
      const types = async (): Promise<void> => {
        press("Chat");
        fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Typed" } });
        press("Send");
        await later(50);
      };
      const shown = () => within(screen.getByRole("log"));

      it("shows and keeps them, over a reopening too, and sends them itself once there is none", async () => {
        await open();
        await toChat();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        let isDeaf = true;
        answers("talk_start", () => never);
        answers("talk_follow", (really) => (isDeaf ? never : really()));
        await waits();
        await types();
        expect(shown().getAllByText("Typed")).toHaveLength(1);
        expect(shown().getByText("Waiting to send")).toBeDefined();
        expect(kept()).toEqual(["Typed"]);
        expect(said()).toEqual([]);
        isDeaf = false;
        await later(8_000);
        await waitFor(() => expect(said()).toEqual(["Typed"]));
        await waitFor(() => expect(kept()).toEqual([]));
        await later(5_000);
        expect(said()).toEqual(["Typed"]);
      });

      it("still has them when the app closed before that was known", async () => {
        await open();
        await toChat();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        answers("talk_start", () => never);
        answers("talk_follow", () => never);
        await waits();
        await types();
        cleanup();
        stop();
        native.install();
        vi.clearAllTimers();
        await open();
        await waitFor(() => expect(said()).toEqual(["Typed"]));
      });

      it("gives them once, and at once, to one that runs", async () => {
        await open();
        await toChat();
        let isDeaf = true;
        const given: unknown[] = [];
        answers("talk_typed", (really, { message }) => (given.push((message as Outgoing).text), really()));
        answers("talk_follow", (really) => (isDeaf ? never : really()));
        answers("talk_start", async (really) => {
          Object.assign(native, { talkFollower: null });
          await really();
          native.talks({ phase: "listening", microphone: "on" });
          return never;
        });
        await waits();
        await types();
        expect(given).toEqual(["Typed"]);
        expect(shown().getAllByText("Typed")).toHaveLength(1);
        isDeaf = false;
        await later(8_000);
        expect(bar()!.textContent).toContain("Microphone on");
        expect(native.talk!.messages.map((m) => m.text)).toEqual(["Typed"]);
        expect(shown().getAllByText("Typed")).toHaveLength(1);
        expect(given).toEqual(["Typed"]);
        expect(said()).toEqual([]);
      });

      it("says so when they can’t be kept", async () => {
        await open();
        await toChat();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        answers("talk_start", () => never);
        answers("talk_follow", () => never);
        await waits();
        answers("saved_write", () => Promise.reject(new Error("full")));
        await types();
        expect(await screen.findByText(/couldn’t save your message/)).toBeDefined();
      });
    });

    it("asks no more than one thing at a time, though it failed late", async () => {
      await open();
      await toChat();
      let fails = (): void => undefined;
      let asked = 0;
      answers("talk_start", () => new Promise((_, reject) => (fails = () => reject(new Error("lost")))));
      answers("talk_follow", () => (asked++, never));
      await waits();
      expect(asked).toBe(1);
      await act(async () => fails());
      await later(28_000);
      expect(asked).toBe(5);
    });

    it("is over once an End was answered, though nothing is heard of it", async () => {
      await open();
      await toChat();
      answers("talk_start", () => never);
      answers("talk_follow", () => never);
      await waits();
      press("End");
      await later(8_000);
      const { useSpoken } = await import("./spoken");
      expect(useSpoken.getState().taken).toBeNull();
      expect(bar()).toBeNull();
    });

    it("is over at once when it was ended early and there is none", async () => {
      await open();
      await toChat();
      answers("talk_start", () => never);
      press("Talk with Desk");
      await later(1_000);
      expect(started()).toBe(0);
      press("End");
      await later(200);
      const { useSpoken } = await import("./spoken");
      expect(useSpoken.getState().taken).toBeNull();
      expect(bar()).toBeNull();
    });

    it("tells of another that runs, and doesn’t begin", async () => {
      await open();
      await toChat();
      answers("talk_start", async (really) => {
        Object.assign(native, { talkFollower: null });
        await really();
        native.talks({ agent: "juno", phase: "listening", microphone: "on" });
        return never;
      });
      await waits();
      expect(await screen.findByRole("heading", { name: "Another conversation is still going on" })).toBeDefined();
      press("Open the chat");
      expect(within(bar()!).getByText("Talking with Juno")).toBeDefined();
      expect(bar()!.textContent).toContain("Microphone on");
    });

    it("asks at once when starting failed for no reason that is known", async () => {
      await open();
      await toChat();
      answers("talk_start", async (really) => {
        Object.assign(native, { talkFollower: null });
        await really();
        throw new Error("the answer was lost");
      });
      press("Talk with Desk");
      await waitFor(() => expect(native.talk?.phase).toBe("starting"));
      await goesOn({ phase: "listening", microphone: "on" });
      await waitFor(() => expect(microphone()).toBe("Microphone on"));
    });
  });

  it("leaves nothing to be told of one that was called off while it waited its turn", async () => {
    await open();
    await toChat();
    let goes = (): void => undefined;
    native.opensTalk = new Promise((resolve) => (goes = resolve));
    press("Talk with Desk");
    await waitFor(() => expect(started()).toBe(1));
    press("End");
    press("Back to talking with Desk");
    press("End");
    native.setSpeech({}, { step: { type: "missing" } });
    await later();
    await act(async () => goes());
    await later(100);
    const { useTalking } = await import("./talking");
    expect(useTalking.getState().attempt).toBeNull();
    expect(started()).toBe(1);
  });

  it("says that it is ending until the native side does, and nothing of the microphone but what that says", async () => {
    await open();
    await talks({ phase: "listening", microphone: "on", listens: "held", isHeld: true });
    let isLost = true;
    answers("talk_end", (really) => (isLost ? never : really()));
    press("End");
    await later(3_000);
    expect(label()).toBe("Ending…");
    expect(microphone()).toBe("Microphone on");
    expect(button("End").hasAttribute("disabled")).toBe(true);
    expect(native.talkHears).toEqual([]);
    press("Chat");
    expect(bar()!.textContent).toContain("Microphone on · Ending…");
    isLost = false;
    await later(1_100);
    expect(bar()).toBeNull();
  });

  it("doesn’t take an end that is only settled by the next beginning for the end of that", async () => {
    await open();
    await toChat();
    let begins = 0;
    answers("talk_start", (really) => (++begins === 1 ? never : really().then(() => never)));
    answers("talk_end", () => never);
    press("Talk with Desk");
    await waitFor(() => expect(begins).toBe(1));
    press("End");
    await later(10_500);
    const follows = vi.fn();
    answers("talk_follow", (really) => (follows(), really()));
    press("Talk with Desk");
    await waitFor(() => expect(begins).toBe(2));
    await later();
    expect(follows).not.toHaveBeenCalled();
  });

  it("says that it didn’t end, there and in the bar, and ends it when asked again", async () => {
    await open();
    await talks();
    let fails = true;
    answers("talk_end", (really) => (fails ? Promise.reject(new Error("no")) : really()));
    press("End");
    await later(5_000);
    expect(await over().findByText("It didn’t end. Try again.")).toBeDefined();
    expect(microphone()).toBe("Microphone on");
    press("Chat");
    expect(bar()!.textContent).toContain("It didn’t end. Try again.");
    fails = false;
    fireEvent.click(within(bar()!).getByRole("button", { name: "End" }));
    await waitFor(() => expect(bar()).toBeNull());
  });

  describe("while an end goes unanswered", () => {
    /** Desk still has the microphone. */
    const isDesk = () => expect(native.talk).toMatchObject({ agent: "desk", microphone: "on" });
    const toJuno = async (): Promise<void> => {
      await open();
      await talks();
      answers("talk_end", () => never);
      press("Back, and keep talking");
      press(/^Choose an agent/);
      fireEvent.click(await over().findByRole("button", { name: "Talk with Juno" }));
      await screen.findByRole("heading", { name: "You’re talking with Desk" });
      expect(over().getByText("Microphone on")).toBeDefined();
      press("End that, and talk with Juno");
    };

    it("says on the next one’s screen that the microphone is on, and aloud nothing", async () => {
      await toJuno();
      await later(3_000);
      isDesk();
      expect(screen.getByRole("heading", { name: "Talking with Juno" })).toBeDefined();
      expect([label(), microphone()]).toEqual(["Starting…", "Microphone on"]);
      expect(spokenUp()).toBe("");
    });

    it("says on the next one’s screen that the microphone may be on, while nothing was heard of the last", async () => {
      await open();
      await toChat();
      answers("talk_start", () => Promise.resolve());
      answers("talk_end", () => never);
      press("Talk with Desk");
      await later();
      press("Back, and keep talking");
      press(/^Choose an agent/);
      fireEvent.click(await over().findByRole("button", { name: "Talk with Juno" }));
      expect(await over().findByText("The microphone may be on")).toBeDefined();
      press("End that, and talk with Juno");
      await later(1_000);
      expect(screen.getByRole("heading", { name: "Talking with Juno" })).toBeDefined();
      expect(microphone()).toBe("The microphone may be on");
    });

    it("doesn’t say on the next one’s screen that the last didn’t end", async () => {
      await toJuno();
      await later(6_000);
      isDesk();
      expect(label()).toBe("Starting…");
      expect(over().queryByText("It didn’t end. Try again.")).toBeNull();
    });

    it("says that the microphone is on once the last takes too long to close, until it has", async () => {
      await toJuno();
      await later(8_500);
      isDesk();
      expect(over().getByRole("heading", { name: "The last conversation is still closing" })).toBeDefined();
      expect(over().getByText("Microphone on")).toBeDefined();
      await act(async () => native.talks({ phase: "ended", microphone: "off", why: "asked" }));
      await waitFor(() => expect(over().queryByText(/^Microphone/)).toBeNull());
    });

    it("can still be muted, which is asked for with it", async () => {
      await open();
      await talks();
      const asked: unknown[] = [];
      answers("talk_end", (_, args) => (asked.push(args.asks), never));
      press("End");
      await later(100);
      expect(label()).toBe("Ending…");
      press("Mute");
      await later(1_500);
      expect(asked.at(-1)).toEqual(expect.arrayContaining([expect.objectContaining({ what: "mute", on: true })]));
      expect(label()).toBe("Ending…");
    });

    it("isn’t said in the bar to need them", async () => {
      await open();
      await talks({ phase: "thinking", microphone: "on", asks: [{ what: "signIn", words: "" }] });
      press("Chat");
      expect(bar()!.textContent).toContain("Needs you");
      answers("talk_end", () => never);
      fireEvent.click(within(bar()!).getByRole("button", { name: "End" }));
      expect(bar()!.textContent).toContain("Microphone on · Ending…");
      expect(bar()!.textContent).not.toContain("Needs you");
    });

    it("isn’t said to have failed any more once it is over", async () => {
      await open();
      await talks();
      answers("talk_end", () => never);
      press("End");
      await later(5_500);
      const { useTalking } = await import("./talking");
      expect(useTalking.getState().ending).toBe("late");
      await act(async () => native.talks({ phase: "ended", microphone: "off", why: "asked" }));
      await waitFor(() => expect(useTalking.getState().ending).toBeNull());
    });
  });

  it("is ending until it is over, not until the native side says why", async () => {
    await open();
    await talks();
    let closes = (): void => undefined;
    native.closesTalk = new Promise((resolve) => (closes = resolve));
    const { useTalking } = await import("./talking");
    press("End");
    await later(1_000);
    expect(native.talk).toMatchObject({ phase: "listening", why: "asked" });
    expect(useTalking.getState().ending).toBe("asked");
    await act(async () => closes());
    await later();
    expect(useTalking.getState().ending).toBeNull();
  });

  it("is ending no more once that was answered of one that was never heard of", async () => {
    await open();
    await toChat();
    answers("talk_start", () => never);
    press("Talk with Desk");
    await later();
    press("End");
    const { useTalking } = await import("./talking");
    expect(useTalking.getState().ending).toBe("asked");
    await later(6_000);
    expect(useTalking.getState().ending).toBeNull();
  });

  it("still says how things are in words that this page doesn’t know", async () => {
    await open();
    await talks({ phase: "listening", microphone: "shared" as never });
    expect(microphone()).toBe("Microphone on");
    await goesOn({ phase: "dreaming" as never });
    expect(label()).toBe("In a conversation with Desk");
    await goesOn({ phase: "paused", microphone: "off", why: "tired" as never });
    expect(label()).toBe("Paused");
    await goesOn({ phase: "ended", why: "bored" as never });
    expect(over().getByRole("heading", { name: "The conversation ended" })).toBeDefined();
  });

  /** Has the page itself fail. */
  const breaks = async (): Promise<void> => {
    cleanup();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { Failed } = await import("./Failed");
    const Breaks = (): never => {
      throw new Error("broken");
    };
    render(
      <Failed>
        <Breaks />
      </Failed>,
    );
  };

  it("says that the microphone is on, and ends it, when the page itself failed", async () => {
    await open();
    await talks();
    await breaks();
    expect(screen.getByText("You’re still talking with an agent. Microphone on.")).toBeDefined();
    press("End the conversation");
    await waitFor(() => expect(screen.queryByText(/still talking/)).toBeNull());
    expect(native.talk!.phase).toBe("ended");
  });

  it("goes by the native side’s microphone, not by what was asked", async () => {
    await open();
    await talks({ phase: "listening", microphone: "on", why: "asked" });
    expect([label(), microphone()]).toEqual(["Ending…", "Microphone on"]);
    press("Chat");
    expect(bar()!.textContent).toContain("Microphone on · Ending…");
    await breaks();
    expect(screen.getByText("Ending… Microphone on.")).toBeDefined();
    await goesOn({ microphone: "off" });
    expect(screen.getByText("Ending… Microphone off.")).toBeDefined();
    await goesOn({ microphone: "on" });
    expect(screen.getByText("Ending… Microphone on.")).toBeDefined();
  });

  it("says where the microphone is when it didn’t end and the page itself failed", async () => {
    await open();
    await talks();
    await breaks();
    answers("talk_end", () => never);
    press("End the conversation");
    await later(5_500);
    expect(screen.getByText("It didn’t end. Try again. Microphone on.")).toBeDefined();
    expect(button("End the conversation").hasAttribute("disabled")).toBe(false);
    await goesOn({ microphone: "muted" });
    expect(screen.getByText("It didn’t end. Try again. Muted.")).toBeDefined();
  });

  it("says that it ends when the page itself failed, for as long as the native side takes", async () => {
    await open();
    await talks();
    await breaks();
    let isLost = true;
    answers("talk_end", (really) => (isLost ? never : really()));
    native.closesTalk = never;
    press("End the conversation");
    expect(screen.getByText("Ending… Microphone on.")).toBeDefined();
    isLost = false;
    await later(7_000);
    expect(native.talk).toMatchObject({ phase: "listening", microphone: "off", why: "asked" });
    expect(screen.getByText("Ending… Microphone off.")).toBeDefined();
  });
});

describe("while they talk", () => {
  it("keeps who is heard, and the way to change that, off what scrolls", async () => {
    await open();
    await talks({ phase: "speaking", microphone: "on", saying: "Word. ".repeat(400) });
    const foot = screen.getByRole("contentinfo");
    expect(within(foot).getByText("Desk hears everyone nearby for now, not only you.")).toBeDefined();
    expect(within(foot).getByRole("button", { name: "Hold to talk instead" })).toBeDefined();
    expect(foot.closest(".talk-body")).toBeNull();
  });

  it("says that only what got there is in the chat, once the app itself failed", async () => {
    await open();
    await talks();
    await goesOn({ phase: "ended", microphone: "off", why: "failed" });
    expect(over().getByText("So this conversation ended. What got there is in the chat.")).toBeDefined();
  });

  const ASKED = { text: "What’s waiting on me?", isFinal: true };

  it.each<[string, Partial<TalkView>, string, string]>([
    ["listening", {}, "Listening", "Microphone on"],
    ["hearing", { hears: true }, "Hearing you", "Microphone on"],
    ["thinking", { phase: "thinking" }, "Desk is thinking", "Microphone on"],
    ["speaking", { phase: "speaking", saying: "Two things." }, "Desk is speaking", "Microphone on"],
    ["speaking", { phase: "speaking", saying: "Two things.", microphone: "muted" }, "Desk is speaking", "Muted: Desk listens to nobody"],
    ["asking", { phase: "thinking", asks: [{ what: "signIn", words: "" }] }, "Desk is waiting for you", "Microphone on"],
    ["muted", { microphone: "muted" }, "You’re muted", "Desk listens to nobody"],
    ["makingOut", { isHeardThere: true }, "Working out what you said…", "Microphone on"],
    ["makingOut", { listens: "held", isHeardThere: true }, "Working out what you said…", "Microphone on, used only while you press"],
    ["hearing", { isHeardThere: true, hears: true }, "Hearing you", "Microphone on"],
    ["listening", { listens: "held", isHeld: true, isHeardThere: true }, "Listening", "Microphone on"],
    ["muted", { microphone: "muted", isHeardThere: true }, "You’re muted", "Desk listens to nobody"],
    ["resting", { listens: "held" }, "Press and hold to talk", "Microphone on, used only while you press"],
    ["listening", { listens: "held", isHeld: true }, "Listening", "Microphone on"],
    ["starting", { microphone: "off" }, "Starting…", "Microphone off"],
  ])("says that it is %s (%o)", async (is, change, words, mic) => {
    await open();
    await talks({ phase: "listening", microphone: "on", ...change });
    expect([stand(), label(), microphone()]).toEqual([is, words, mic]);
  });

  it("shows words still being made out as such, then the answer, which stays until they are heard again", async () => {
    await open();
    await talks({ phase: "listening", microphone: "on", hears: true, heard: { text: "What’s wai", isFinal: false } });
    const large = () => document.querySelector(".talk-now")!;
    expect(large().textContent).toBe("You: What’s wai…");
    expect(large().hasAttribute("data-over")).toBe(true);
    await goesOn({ hears: false, isHeardThere: true });
    expect(large().textContent).toBe("You: What’s wai");
    await goesOn({ phase: "speaking", isHeardThere: false, heard: ASKED, saying: "Two things." });
    expect(large().textContent).toBe("Desk: Two things.");
    expect(document.querySelector(".talk-before")!.textContent).toBe("You: What’s waiting on me?");
    await goesOn({ phase: "listening", saying: null });
    expect(large().textContent).toBe("Desk: Two things.");
    await goesOn({ heard: { text: "And th", isFinal: false } });
    expect(large().textContent).toBe("You: And th…");
  });

  it("is stopped by one button, which says what it stops, and is never said to hear them while muted", async () => {
    await open();
    await talks({ phase: "speaking", microphone: "on", saying: "Two things." });
    expect(over().getByText("Talk over it, or tap to stop it")).toBeDefined();
    await goesOn({ microphone: "muted" });
    expect(document.querySelector(".talk-cut[data-tap]")!.textContent).toBe("Tap to stop");
    await goesOn({ microphone: "on", interrupts: "byTap" });
    expect(document.querySelector(".talk-cut[data-tap]")!.textContent).toBe("Tap to stop");
    press("Desk is speaking. Stop it, and what it’s doing.");
    await waitFor(() => expect(native.talkAsked).toEqual(["talk_interrupt"]));
  });

  it("is muted and heard again", async () => {
    await open();
    await talks();
    press("Mute");
    await waitFor(() => expect(label()).toBe("You’re muted"));
    press("Unmute");
    await waitFor(() => expect(label()).toBe("Listening"));
    expect(native.talkAsked).toEqual(["talk_mute true", "talk_mute false"]);
  });

  it.each<[TalkPause, string, boolean]>([
    ["phoneCall", "Paused for your call", false],
    ["unplugged", "Your headphones went away", true],
    ["interrupted", "Something else has the sound", true],
    ["noRoute", "There’s no microphone to use", false],
    ["soundReset", "The iPhone’s sound stopped", false],
    ["notAllowed", "Desk may not use the microphone", false],
    ["microphoneSilent", "The microphone hears nothing", false],
    ["microphoneDead", "The microphone isn’t answering", false],
    ["notStarting", "The microphone won’t start", false],
  ])("says why it is paused (%s)", async (why, words, needsTap) => {
    await open();
    await talks({ phase: "paused", microphone: "off", why, needsTap });
    expect([stand(), label(), microphone()]).toEqual(["paused", words, "Microphone off"]);
    expect(screen.queryByRole("button", { name: "Tap to carry on talking" }) !== null).toBe(needsTap);
    expect(screen.queryByRole("button", { name: "Open Settings" }) !== null).toBe(why === "notAllowed" || why.startsWith("microphone"));
    expect(button("Mute").hasAttribute("disabled")).toBe(true);
  });

  it("carries on by a tap, and begins anew once the microphone is allowed", async () => {
    await open();
    await talks({ phase: "paused", microphone: "off", why: "unplugged", needsTap: true });
    press("Tap to carry on talking");
    await waitFor(() => expect(label()).toBe("Listening"));
    await goesOn({ phase: "paused", microphone: "off", why: "notAllowed" });
    press("Try again");
    await waitFor(() => expect(started()).toBe(2));
    expect(native.talk?.phase).toBe("starting");
  });

  it("says that a learner’s words are heard by OpenAI, before they begin", async () => {
    localStorage.clear();
    hub.voices.hearing = [{ place: "computer", agent: "desk", more: true, learning: "es" }];
    hub.voices.hears = true;
    await open();
    await toChat();
    press("Talk with Desk");
    expect(await screen.findByText(/^What you say to Desk goes through your computer to OpenAI/)).toBeDefined();
    expect(screen.queryByText(/only the words are sent/)).toBeNull();
    await later();
    press("Start talking");
    await waitFor(() => expect(started()).toBe(1));
  });

  it("tells the iPhone, as they begin, of an agent heard in more than English", async () => {
    await open();
    await talks();
    expect(native.inMore).toBe(false);
    hub.voices.hearing = [{ place: "computer", agent: "desk", more: true, learning: null }];
    await act(async () => hub.tellAll("voices_changed"));
    await later();
    await goesOn({ phase: "ended", microphone: "off", why: "lost" });
    press("Talk again");
    await waitFor(() => expect(started()).toBe(2));
    expect(native.inMore).toBe(true);
  });

  describe("with OpenAI hearing a learner", () => {
    const SENT = /^What you say to Desk goes through your computer to OpenAI/;
    const learns = (learning: string | null) => (hub.voices.hearing = [{ place: "computer", agent: "desk", more: true, learning }]);
    beforeEach(() => {
      hub.voices.hears = true;
      localStorage.removeItem("talk-openai-known");
    });

    it("says so once to someone who knows what the microphone is for", async () => {
      learns("es");
      await open();
      await toChat();
      press("Talk with Desk");
      expect(await over().findByText(SENT)).toBeDefined();
      expect(over().getByRole("heading", { name: "OpenAI hears what you say" })).toBeDefined();
      expect([started(), over().queryByText(/asks for the microphone/)]).toEqual([0, null]);
      await later();
      press("Start talking");
      await waitFor(() => expect(started()).toBe(1));
      expect(native.maySend).toBe(true);
      await goesOn({ phase: "ended", microphone: "off", why: "lost" });
      await reopen();
      await toChat();
      press("Talk with Desk");
      await waitFor(() => expect(started()).toBe(2));
      expect(native.maySend).toBe(true);
    });

    it("has nothing sent of someone who learns since, and wasn’t told", async () => {
      learns(null);
      await open();
      await talks();
      expect(native.maySend).toBe(false);
      learns("es");
      await act(async () => hub.tellAll("voices_changed"));
      await goesOn({ onlyEnglish: "next" });
      await waitFor(() => expect(over().queryByText(/^Only English is understood for now\. From your next conversation/)).not.toBeNull());
      await goesOn({ phase: "ended", microphone: "off", onlyEnglish: null, why: "lost" });
      press("Talk again");
      expect(await over().findByText(SENT)).toBeDefined();
      await later();
      press("Start talking");
      await waitFor(() => expect(started()).toBe(2));
      expect(native.maySend).toBe(true);
    });

    it("says what the iPhone understands by itself, without the model for more", async () => {
      native.speech = withLanguages(native.speech, { type: "missing" });
      learns("es");
      await open();
      await toChat();
      press("Talk with Desk");
      expect(await over().findByText("This iPhone itself understands only English until you fetch the model for more languages.")).toBeDefined();
      await act(async () => native.setSpeech({ cantLoad: true }, { step: { type: "ready" } }, "languages"));
      expect(await over().findByText("This iPhone couldn’t load the model for more languages, so by itself it understands only English.")).toBeDefined();
      await act(async () => native.setSpeech({ cantLoad: false }));
      await waitFor(() => expect(over().queryByText(/only English/)).toBeNull());
    });

    it("says so again to someone who left it", async () => {
      learns("es");
      await open();
      await toChat();
      press("Talk with Desk");
      await over().findByText(SENT);
      press("Back");
      press("Talk with Desk");
      expect(await over().findByText(SENT)).toBeDefined();
      expect(started()).toBe(0);
    });

    it("says so before they talk again with an agent they have begun to learn with", async () => {
      learns(null);
      await open();
      await talks();
      await goesOn({ phase: "ended", microphone: "off", why: "lost" });
      learns("es");
      await act(async () => hub.tellAll("voices_changed"));
      await later();
      press("Talk again");
      expect(await over().findByText(SENT)).toBeDefined();
      expect(started()).toBe(1);
      press("Start talking");
      await waitFor(() => expect(started()).toBe(2));
    });

    it("says that it may be so before there is a key, which can come while they talk", async () => {
      hub.voices.hears = false;
      learns("es");
      await open();
      await toChat();
      press("Talk with Desk");
      expect(await over().findByText(/^Once your computer has your OpenAI key, what you say to Desk goes through it to OpenAI/)).toBeDefined();
      expect(over().getByRole("heading", { name: "OpenAI may hear what you say" })).toBeDefined();
      expect(over().getByText(/Until then, this iPhone hears you itself\.$/)).toBeDefined();
      learns("ja");
      await act(async () => hub.tellAll("voices_changed"));
      expect(await over().findByText(/This iPhone doesn’t understand Japanese by itself\.$/)).toBeDefined();
      await later();
      press("Start talking");
      await waitFor(() => expect(started()).toBe(1));
    });

    it("says nothing of it of an agent that no language is learnt with", async () => {
      learns(null);
      await open();
      await talks();
      expect(started()).toBe(1);
      expect(localStorage.getItem("talk-openai-known")).toBeNull();
    });
  });

  it("says that the connection is lost, and what else Desk has to say", async () => {
    await open();
    await talks({ phase: "listening", microphone: "on", connection: "lost", notice: "The phone is getting hot." });
    expect(over().getByText(/Can’t reach .* just now/)).toBeDefined();
    expect(over().getByText("The phone is getting hot.")).toBeDefined();
  });

  it.each<[TalkLack, string | null, string]>([
    ["notConnected", "Fish Audio", "Your computer isn’t connected, so Desk has the built-in voice for now."],
    ["computerSilent", "Fish Audio", "Your computer isn’t answering as it should, so Desk has the built-in voice for now."],
    ["phoneRemoved", "Fish Audio", "Your computer has removed this phone, so Desk has the built-in voice for now."],
    ["phoneNotAllowed", "Fish Audio", "Your computer doesn’t let this phone use its voices, so Desk has the built-in voice for now."],
    ["noCredit", "Fish Audio", "Fish Audio has no credit left, so Desk has the built-in voice for now."],
    ["notMoved", null, "Open Desk on your computer once to use its voices here. Until then Desk has the built-in voice."],
  ])("says why the agent hasn’t its own voice, for as long as that is so (%s)", async (why, provider, words) => {
    await open();
    await talks({ lacks: { why, provider } });
    expect(over().getByText(words)).toBeDefined();
    await goesOn({ lacks: null });
    expect(over().queryByText(words)).toBeNull();
  });

  describe("where only English is understood", () => {
    const isHeard = (learning: string | null) => {
      native.speech = withLanguages(native.speech, { type: "missing" });
      hub.voices.hearing = [{ place: "computer", agent: "desk", more: true, learning }];
      hub.voices.hears = true;
    };
    const only = () => over().queryByText(/[Oo]nly English is understood/, { ignore: ".heard" });

    it("says so until the model for more is fetched, by a button with its size", async () => {
      isHeard(null);
      await open();
      await talks({ phase: "listening", microphone: "on", onlyEnglish: "notFetched" });
      expect(only()?.textContent).toBe("Only English is understood until you fetch the model for more languages.");
      press(/^Fetch it: 671\sMB$/);
      await waitFor(() => expect(native.fetched).toEqual([["languages", "free"]]));
      expect(await over().findByRole("button", { name: /^Fetching, / })).toBeDefined();
      await act(async () => native.setSpeech({}, { step: { type: "ready" } }, "languages"));
      await waitFor(() => expect(only()?.textContent).toBe("Only English is understood for now. From your next conversation, more languages are."));
      expect(over().queryByRole("button", { name: /^Fetch/ })).toBeNull();
    });

    it("says it of a learner for as long as the computer can’t hear them", async () => {
      isHeard("es");
      await open();
      await talks();
      expect(only()).toBeNull();
      await goesOn({ onlyEnglish: "notFetched" });
      expect(only()?.textContent).toMatch(/^Your computer can’t hear you just now\./);
      expect(button(/^Fetch it: 671\sMB$/)).toBeDefined();
      await goesOn({ onlyEnglish: null });
      expect(only()).toBeNull();
    });

    it("says what no model of the phone knows", async () => {
      isHeard("ja");
      await open();
      await talks({ phase: "listening", microphone: "on", onlyEnglish: "notFetched" });
      expect(over().getByText("Your computer can’t hear you just now. This iPhone doesn’t understand Japanese by itself.")).toBeDefined();
      expect(over().queryByRole("button", { name: /^Fetch/ })).toBeNull();
      hub.voices.hears = false;
      await act(async () => hub.tellAll("voices_changed"));
      for (const onlyEnglish of ["notFetched", "next"] as const) {
        await goesOn({ onlyEnglish });
        expect(await over().findByText(/^Add your OpenAI key in Desk .* This iPhone doesn’t understand Japanese by itself\.$/)).toBeDefined();
        expect(over().queryByRole("button", { name: /^Fetch/ })).toBeNull();
      }
    });

    it("says that the model couldn’t be loaded, with nothing to fetch", async () => {
      isHeard(null);
      await open();
      await talks({ phase: "listening", microphone: "on", onlyEnglish: "cantLoad" });
      expect(only()?.textContent).toBe("This iPhone couldn’t load the model for more languages, so only English is understood.");
      isHeard("es");
      await act(async () => hub.tellAll("voices_changed"));
      await waitFor(() => expect(only()?.textContent).toMatch(/^Your computer can’t hear you just now, and this iPhone couldn’t load/));
      expect(over().queryByRole("button", { name: /^Fetch/ })).toBeNull();
      isHeard("ja");
      await act(async () => hub.tellAll("voices_changed"));
      expect(await over().findByText(/This iPhone doesn’t understand Japanese by itself\.$/)).toBeDefined();
    });

    it("has no button for it among what waits for them", async () => {
      isHeard(null);
      await open();
      await talks({ phase: "thinking", microphone: "on", onlyEnglish: "notFetched", asks: [{ what: "signIn", words: "sign in" }] });
      expect(only()).not.toBeNull();
      expect(over().queryByRole("button", { name: /^Fetch/ })).toBeNull();
      await goesOn({ phase: "listening", asks: [] });
      expect(button(/^Fetch it: 671\sMB$/)).toBeDefined();
    });

    it("says so before the first conversation", async () => {
      isHeard(null);
      localStorage.clear();
      await open();
      await toChat();
      press("Talk with Desk");
      expect(await over().findByText("Only English is understood until you fetch the model for more languages.")).toBeDefined();
    });

    it("says that Japanese is understood from the next conversation, when chosen since", async () => {
      isHeard("ja");
      await open();
      await talks({ phase: "listening", microphone: "on", onlyEnglish: "next" });
      expect(over().getByText("From your next conversation, Japanese is understood. This iPhone doesn’t understand Japanese by itself.")).toBeDefined();
    });

    it("has VoiceOver say so once, while nobody is listened to", async () => {
      const told = "Only English is understood until you fetch the model for more languages.";
      isHeard(null);
      await open();
      await talks({ microphone: "off" });
      expect(spokenUp()).toContain(told);
      await goesOn({ phase: "ended", microphone: "off", why: "lost" });
      press("Talk again");
      await waitFor(() => expect(started()).toBe(2));
      isHeard("es");
      await act(async () => hub.tellAll("voices_changed"));
      await goesOn({ phase: "listening", microphone: "on" });
      await waitFor(() => expect(spokenUp()).toBe(""));
      await goesOn({ onlyEnglish: "notFetched" });
      expect(spokenUp()).toBe("");
      await goesOn({ microphone: "muted" });
      expect(spokenUp()).toMatch(/^You’re mutedYour computer can’t hear you just now\./);
      await goesOn({ microphone: "on", listens: "held" });
      expect(spokenUp()).toMatch(/^Your computer can’t hear you just now\./);
      await goesOn({ onlyEnglish: null });
      expect(spokenUp()).toBe("");
      await goesOn({ onlyEnglish: "notFetched" });
      expect(spokenUp()).toMatch(/only English is understood\.$/);
    });

    it("says when what was chosen since counts", async () => {
      isHeard("es");
      await open();
      await talks({ phase: "listening", microphone: "on", onlyEnglish: "next" });
      expect(only()?.textContent).toMatch(/From your next conversation/);
      expect(over().queryByRole("button", { name: /^Fetch/ })).toBeNull();
    });
  });

  it("says that Desk hears everyone, but not while it hears nobody", async () => {
    await open();
    await talks();
    expect(over().getByText("Desk hears everyone nearby for now, not only you.")).toBeDefined();
    await goesOn({ microphone: "muted" });
    expect(over().queryByText(/everyone nearby/)).toBeNull();
  });

  it("shows what wasn’t sent and what may have been, and sends it again", async () => {
    await open();
    await talks({ phase: "listening", microphone: "on", messages: [message("Not there"), message("Maybe", { state: "unsure" }), message("Got there", { state: "kept" })] });
    const left = within(await over().findByRole("region", { name: "Didn’t get there" }));
    expect(left.getByText("Not sent")).toBeDefined();
    expect(left.getByText("May already have been sent")).toBeDefined();
    expect(left.queryByText("Got there")).toBeNull();
    fireEvent.click(left.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(native.talk!.messages.some((m) => m.text === "Maybe" && m.state === "waiting")).toBe(true));
  });

  it("tells VoiceOver only what nobody could mishear", async () => {
    await open();
    await talks();
    expect(spokenUp()).toBe("");
    await goesOn({ phase: "speaking", saying: "Two things.", microphone: "muted" });
    expect(spokenUp()).toBe("");
    await goesOn({ phase: "listening", saying: null });
    expect(spokenUp()).toBe("You’re muted");
    await goesOn({ phase: "paused", microphone: "off", why: "phoneCall" });
    expect(spokenUp()).toBe("Paused for your call");
    await goesOn({ phase: "ended", why: "idle" });
    expect(spokenUp()).toBe("Ended. Nobody spoke for a while");
  });
});

describe("what the agent asks for", () => {
  const approval = [{ what: "approval", words: "archive 12 emails" }] as const;

  it("is answered on the app’s own card, and is gone once it was", async () => {
    hub.people.sam!.needs = [need("a", { ask: "archive 12 emails" }), need("b", { who: { kind: "agent", id: "juno", name: "Juno", engine: null }, ask: "do its own" })];
    await open();
    await talks({ phase: "thinking", microphone: "on", heard: { text: "Tidy up", isFinal: true }, asks: [...approval] });
    expect(await over().findByText("Wants to archive 12 emails")).toBeDefined();
    expect(over().queryByText("Wants to do its own")).toBeNull();
    expect(label()).toBe("Desk is waiting for you");
    expect(over().queryByText("Tidy up")).toBeNull();
    hub.people.sam!.needs = [];
    const { readNeeds } = await import("./live");
    await act(() => settled(readNeeds("mac")));
    await waitFor(() => expect(over().queryByText("Wants to archive 12 emails")).toBeNull());
    expect(over().queryByText("Desk needs your approval")).toBeNull();
    expect(label()).toBe("Desk is thinking");
    press("Chat");
    expect(within(bar()!).queryByText(/Needs you/)).toBeNull();
  });

  it.each([
    ["Allow once", "allow"],
    ["Don’t allow", "deny"],
  ])("is answered with the button %s", async (name, choice) => {
    const at: DecideRef = { kind: "batch", batch: "b1", requestIds: ["r"] };
    hub.people.sam!.needs = [need("a", { ask: "archive 12 emails", answer: { kind: "decide", at } })];
    await open();
    await talks({ phase: "thinking", microphone: "on", asks: [...approval] });
    const button = await over().findByRole("button", { name });
    await later(700);
    fireEvent.click(button);
    await waitFor(() => expect(label()).toBe("Desk is thinking"));
    const given = native.asked.filter((r) => r.method === "POST" && r.path === "/api/desk/needs/decide");
    expect(given.map((r) => r.body)).toEqual([expect.objectContaining({ at, choice })]);
  });

  it("stands over all that changes as Desk speaks", async () => {
    hub.people.sam!.needs = [need("a", { ask: "archive 12 emails" })];
    await open();
    await talks({ phase: "speaking", microphone: "on", saying: "I need your approval.", notice: "The phone is getting hot.", connection: "lost", asks: [...approval] });
    const card = await over().findByRole("region", { name: "Wants to archive 12 emails" });
    const changing = [over().getByText("I need your approval."), over().getByText("The phone is getting hot."), over().getByText(/^Can’t reach/)];
    changing.forEach((el) => expect(card.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
  });

  it("holds still under the lines above, which keep the room for the longest", async () => {
    hub.people.sam!.needs = [need("a", { ask: "archive 12 emails" })];
    await open();
    await talks({ phase: "speaking", microphone: "on", saying: "I need your approval." });
    const room = () => [".talk-stand", ".talk-microphone"].map((line) => ({ ...document.querySelector<HTMLElement>(line)!.dataset }));
    expect(room()).toEqual([{}, {}]);
    await goesOn({ asks: [...approval] });
    const kept = [{ room: "Desk is waiting for you", or: "You’re muted" }, { room: "Muted: Desk listens to nobody" }];
    expect(room()).toEqual(kept);
    await goesOn({ phase: "listening", saying: null });
    expect(room()).toEqual(kept);
    await goesOn({ microphone: "muted" });
    expect(room()).toEqual(kept);
    await goesOn({ microphone: "on", listens: "held", isHeld: true });
    expect(room()).toEqual([{ room: "Desk is waiting for you", or: "Press and hold to talk" }, { room: "Microphone on, used only while you press" }]);
  });

  it("changes no button’s place among those always in view, whatever is asked or goes on", async () => {
    hub.people.sam!.needs = [need("a", { ask: "archive 12 emails" })];
    await open();
    await talks({ phase: "thinking", microphone: "on" });
    const row = () => within(document.querySelector<HTMLElement>(".talk-foot .talk-controls")!).getAllByRole<HTMLButtonElement>("button");
    const first = row();
    const isAs = (words: string[], stops: boolean): void => {
      expect(row().map((b) => b.textContent)).toEqual(words);
      expect(row()[2]!.disabled).toBe(!stops);
      expect([row()[0], row()[2], row()[3]]).toEqual([first[0], first[2], first[3]]);
    };
    const words = ["Chat", "Mute", "Stop", "End"];
    isAs(words, false);
    await goesOn({ asks: [...approval] });
    isAs(words, false);
    await goesOn({ phase: "speaking", saying: "I need your approval." });
    isAs(words, true);
    await goesOn({ asks: [] });
    isAs(words, true);
    await goesOn({ microphone: "muted" });
    isAs(["Chat", "Unmute", "Stop", "End"], true);
    await goesOn({ phase: "listening", saying: null, microphone: "on", listens: "held" });
    isAs(["Chat", "Hold to talk", "Stop", "End"], false);
    await goesOn({ phase: "paused", microphone: "off", why: "phoneCall", listens: "open" });
    isAs(words, false);
  });

  it("is stopped by the button in the row too", async () => {
    hub.people.sam!.needs = [need("a", { ask: "archive 12 emails" })];
    await open();
    await talks({ phase: "speaking", microphone: "on", saying: "I need your approval.", asks: [...approval] });
    press("Stop Desk, and what it’s doing");
    expect(native.talkAsked).toEqual(["talk_interrupt"]);
  });


  it("has room while Desk still speaks, until it is answered", async () => {
    hub.people.sam!.needs = [need("a", { ask: "archive 12 emails" })];
    await open();
    await talks({ phase: "speaking", microphone: "on", saying: "I need your approval.", asks: [...approval] });
    await over().findByText("Wants to archive 12 emails");
    const isFull = () => document.querySelector(".talk-body")!.hasAttribute("data-full");
    expect(isFull()).toBe(true);
    hub.people.sam!.needs = [];
    const { readNeeds } = await import("./live");
    await act(() => settled(readNeeds("mac")));
    await waitFor(() => expect(isFull()).toBe(false));
  });

  it("is waited for again when the same is asked once more", async () => {
    const asks = [need("a", { ask: "archive 12 emails" })];
    hub.people.sam!.needs = asks;
    await open();
    await talks({ phase: "thinking", microphone: "on", asks: [...approval] });
    await over().findByText("Wants to archive 12 emails");
    hub.people.sam!.needs = [];
    const { readNeeds } = await import("./live");
    await act(() => settled(readNeeds("mac")));
    await waitFor(() => expect(label()).toBe("Desk is thinking"));
    await goesOn({ asks: [] });
    await goesOn({ asks: [...approval] });
    expect(label()).toBe("Desk is waiting for you");
    expect(await over().findByText("Desk needs your approval")).toBeDefined();
  });

  it("is still waited for when they put it off, and can be brought back", async () => {
    hub.people.sam!.needs = [need("a", { ask: "archive 12 emails", answer: { kind: "decide", at: { kind: "batch", batch: "b1", requestIds: ["r"] } } })];
    await open();
    await talks({ phase: "thinking", microphone: "on", asks: [...approval] });
    await over().findByText("Wants to archive 12 emails");
    hub.people.sam!.items = [item("i", { state: "snoozed", approval: { batch: "b1", card: "c", since: "" } })];
    const { readNeeds } = await import("./live");
    await act(() => settled(readNeeds("mac")));
    const wake = await over().findByRole("button", { name: "Wake" });
    expect(over().getByText("Snoozed")).toBeDefined();
    hub.people.sam!.items = [{ ...hub.people.sam!.items[0]!, snoozedUntil: "2026-12-26T12:08:00Z" }];
    await act(() => settled(readNeeds("mac")));
    expect(await over().findByText(/^Snoozed · back \S/)).toBeDefined();
    expect(over().queryByRole("button", { name: "Allow once" })).toBeNull();
    expect(label()).toBe("Desk is waiting for you");
    await later(700);
    fireEvent.click(wake);
    expect(await over().findByRole("button", { name: "Allow once" })).toBeDefined();
  });

  it("isn’t taken for one that is already known, when the same is asked again", async () => {
    await open();
    await talks({ phase: "thinking", microphone: "on", asks: [...approval] });
    await over().findByText("Desk needs your approval");
    let reads = (): void => undefined;
    hub.holds.set("GET /api/desk/floor", new Promise((resolve) => (reads = resolve)));
    await goesOn({ asks: [] });
    await goesOn({ asks: [...approval] });
    expect(over().queryByText("Desk needs your approval")).toBeNull();
    const first = reads;
    await goesOn({ asks: [] });
    await goesOn({ asks: [...approval] });
    hub.holds.set("GET /api/desk/floor", never);
    await act(async () => first());
    await later();
    expect(over().queryByText("Desk needs your approval")).toBeNull();
  });

  it("isn’t a question that is still open", async () => {
    hub.people.sam!.needs = [need("a", { ask: "archive 12 emails" }), need("q", { kind: "question", ask: "Which first?" })];
    await open();
    await talks({ phase: "thinking", microphone: "on", asks: [...approval] });
    await over().findByText("Wants to archive 12 emails");
    expect(over().queryByText(/Which first/)).toBeNull();
    hub.people.sam!.needs = hub.people.sam!.needs.slice(1);
    const { readNeeds } = await import("./live");
    await act(() => settled(readNeeds("mac")));
    await waitFor(() => expect(label()).toBe("Desk is thinking"));
  });

  it("is told beside another that they put off", async () => {
    hub.people.sam!.needs = [need("a", { ask: "archive 12 emails" }), need("b", { ask: "book a table", answer: { kind: "decide", at: { kind: "batch", batch: "b1", requestIds: ["r"] } } })];
    hub.people.sam!.items = [item("i", { state: "snoozed", approval: { batch: "b1", card: "c", since: "" } })];
    await open();
    await talks({ phase: "thinking", microphone: "on", asks: [...approval] });
    expect(await over().findByText("Wants to archive 12 emails")).toBeDefined();
    expect(over().getByText("Wants to book a table")).toBeDefined();
    expect(over().getAllByRole("button", { name: "Wake" })).toHaveLength(1);
    expect(over().getAllByRole("button", { name: "Allow once" })).toHaveLength(1);
  });

  it("is said in words where there is no card of it", async () => {
    await open();
    await talks({ phase: "thinking", microphone: "on", asks: [...approval] });
    const said = within(await over().findByRole("region", { name: "Approval" }));
    expect(said.getByText("archive 12 emails")).toBeDefined();
    fireEvent.click(said.getByRole("button", { name: "See what needs you" }));
    expect(document.querySelector(".talking")).toBeNull();
    expect(within(bar()!).getByText("Microphone on · Needs you")).toBeDefined();
  });

  it("sends the person to their computer to sign in, or for a workspace’s approval", async () => {
    const works = new RemoteHub("works", [{ id: "scout", name: "Scout", default: true }], () => undefined);
    native.hubs.set("works", works.as());
    native.setWorkspaces({ hubs: [workspace("works")] });
    await open();
    await toChat();
    press(/^Choose an agent/);
    fireEvent.click(await over().findByRole("button", { name: "Talk with Scout" }));
    await waitFor(() => expect(native.talk?.place).toBe("works"));
    await goesOn({ phase: "thinking", microphone: "on", asks: [...approval, { what: "signIn", words: "To read your calendar." }] });
    expect(over().getByText("Answer it in Desk on your computer.")).toBeDefined();
    expect(over().getByText("Do that in Desk on your computer.")).toBeDefined();
    expect(over().getByText("To read your calendar.")).toBeDefined();
  });
});

describe("leaving the screen", () => {
  it("keeps the conversation going under a bar, and typed messages go into it", async () => {
    await open();
    await talks();
    expect(bar()).toBeNull();
    press("Chat");
    expect(within(bar()!).getByText("Talking with Desk")).toBeDefined();
    expect(within(bar()!).getByText("Microphone on")).toBeDefined();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Typed" } });
    press("Send");
    await waitFor(() => expect(native.talk!.messages.map((m) => m.text)).toEqual(["Typed"]));
    expect(screen.getByRole("log").getAttribute("aria-live")).toBe("off");
    const back = () => button("Back to talking with Desk").hasAttribute("data-lit");
    expect(back()).toBe(true);
    await goesOn({ microphone: "muted" });
    expect(within(bar()!).getByText("Muted")).toBeDefined();
    expect(back()).toBe(false);
    fireEvent.click(within(bar()!).getByRole("button", { name: /Talking with Desk/ }));
    expect(await screen.findByRole("heading", { name: "Talking with Desk" })).toBeDefined();
    expect(bar()).toBeNull();
    await later();
    expect(started()).toBe(1);
  });

  it("ends it from the bar, and says nothing more of an end they asked for", async () => {
    await open();
    await talks();
    press("Chat");
    fireEvent.click(within(bar()!).getByRole("button", { name: "End" }));
    await waitFor(() => expect(bar()).toBeNull());
  });

  it("says in the bar why it ended by itself, until that was seen", async () => {
    await open();
    await talks();
    press("Chat");
    await goesOn({ phase: "ended", microphone: "off", why: "lost" });
    expect(within(bar()!).getByText("The connection was lost")).toBeDefined();
    fireEvent.click(within(bar()!).getByRole("button", { name: "Dismiss" }));
    expect(bar()).toBeNull();
  });

  it("doesn’t tell of the same end twice", async () => {
    await open();
    await talks();
    press("Chat");
    await goesOn({ phase: "ended", microphone: "off", why: "lost" });
    fireEvent.click(within(bar()!).getByRole("button", { name: "Dismiss" }));
    await goesOn({});
    expect(bar()).toBeNull();
  });

  it("says in the bar that it never began, once they left while it was starting", async () => {
    await open();
    await toChat();
    let goes = (): void => undefined;
    native.opensTalk = new Promise((resolve) => (goes = resolve));
    native.refuses = "noSound";
    press("Talk with Desk");
    await waitFor(() => expect(started()).toBe(1));
    press("Back, and keep talking");
    await act(async () => goes());
    expect(await within(bar()!).findByText("The microphone didn’t start")).toBeDefined();
    expect(within(bar()!).getByText("Your talk with Desk didn’t begin")).toBeDefined();
    fireEvent.click(within(bar()!).getByRole("button", { name: /didn’t begin/ }));
    expect(await screen.findByRole("button", { name: "Try again" })).toBeDefined();
    press("Back");
    expect(bar()).toBeNull();
  });

  it("tells of an end that came while no page was there", async () => {
    await open();
    await talks();
    cleanup();
    stop();
    native.talks({ phase: "ended", microphone: "off", why: "lost" });
    await open();
    expect(within(bar()!).getByText("The connection was lost")).toBeDefined();
  });

  it("keeps the bar over an app that has nothing else to show", async () => {
    await open();
    await talks();
    press("Chat");
    act(() => native.set("mac", { link: "removed" }));
    await waitFor(() => expect(screen.queryByRole("navigation")).toBeNull());
    expect(within(bar()!).getByText("Microphone on")).toBeDefined();
  });

  it("is back in it at once after a reload, with what goes on now", async () => {
    await open();
    await talks({ phase: "speaking", microphone: "on", saying: "Two things." });
    await reopen();
    expect(label()).toBe("Desk is speaking");
    await later();
    expect(started()).toBe(1);
    expect(native.talk?.phase).toBe("speaking");
  });

  it("isn’t brought back by one that is over", async () => {
    await open();
    await talks();
    await goesOn({ phase: "ended", microphone: "off", why: "idle" });
    await reopen();
    expect(document.querySelector(".talking")).toBeNull();
    expect(bar()).toBeNull();
  });
});

describe("the end", () => {
  it.each<[TalkEnd, string]>([
    ["asked", "You ended it"],
    ["idle", "Nobody spoke for a while"],
    ["tooHot", "Your iPhone got too hot"],
    ["lost", "The connection was lost"],
    ["refusesPhone", "no longer lets this phone in"],
    ["mayNotHear", "This phone may not listen to Desk"],
    ["updateDesk", "needs a newer Desk"],
    ["tooOld", "is too old to talk with"],
    ["noVoice", "Desk’s voice didn’t start"],
    ["failed", "Something went wrong"],
  ])("says why (%s), and talks again", async (why, words) => {
    await open();
    await talks();
    await goesOn({ phase: "ended", microphone: "off", why });
    expect(over().getByRole("heading", { level: 2 }).textContent).toContain(words);
    expect(document.querySelector(".talk-stage")).toBeNull();
    press("Talk again");
    await waitFor(() => expect(started()).toBe(2));
    expect(label()).toBe("Starting…");
  });

  it("offers no more talk with a place that is no longer here", async () => {
    await open();
    await talks();
    await goesOn({ phase: "ended", microphone: "off", why: "removed" });
    const { invoke } = await import("@tauri-apps/api/core");
    await act(() => invoke("computer_remove", { id: "mac" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Talk again" })).toBeNull());
    expect(button("Close")).toBeDefined();
  });

  it("shows what never got there", async () => {
    await open();
    await talks();
    await goesOn({ phase: "ended", microphone: "off", why: "lost", messages: [message("Not there")] });
    expect(await over().findByText("Not there")).toBeDefined();
    expect(over().getByText("Not sent")).toBeDefined();
  });
});

describe("holding to talk", () => {
  const held = async (): Promise<HTMLElement> => {
    await open();
    await talks();
    press("Hold to talk instead");
    return screen.findByRole("button", { name: "Hold to talk" });
  };
  const holds = () => native.talkAsked.filter((a) => a.startsWith("talk_hold"));

  it("is chosen on the screen, and still is the next time", async () => {
    await held();
    expect(native.talkAsked).toEqual(["talk_listen held"]);
    press("End");
    await screen.findByText("You ended it");
    await reopen();
    await talks();
    expect(native.talk!.listens).toBe("held");
    expect(native.talkAsked).toEqual(["talk_listen held"]);
    press("Listen all the time");
    await waitFor(() => expect(button("Mute")).toBeDefined());
    expect(localStorage.getItem("talk-listens")).toBe("open");
  });

  it("listens to one who was muted as they press", async () => {
    await open();
    await talks({ phase: "listening", microphone: "muted" });
    press("Hold to talk instead");
    await waitFor(() => expect(native.talkAsked).toEqual(["talk_listen held", "talk_mute false"]));
    expect(button("Hold to talk")).toBeDefined();
  });

  it.each<[string, "sends" | "drops", (el: HTMLElement) => void]>([
    ["the finger is lifted", "sends", (el) => fireEvent.pointerUp(el, { pointerId: 1 })],
    ["the touch is cancelled", "drops", (el) => fireEvent.pointerCancel(el, { pointerId: 1 })],
    ["the button loses it", "drops", (el) => fireEvent.lostPointerCapture(el, { pointerId: 1 })],
    ["the page goes", "drops", () => fireEvent(window, new Event("pagehide"))],
    ["something comes over the app", "drops", () => fireEvent.blur(window)],
    [
      "the page is hidden",
      "drops",
      () => {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        fireEvent(document, new Event("visibilitychange"));
        vi.restoreAllMocks();
      },
    ],
    ["they leave the screen", "drops", () => press("Back, and keep talking")],
  ])("lets go once when %s, and %s what was said", async (_, does, letsGo) => {
    const el = await held();
    fireEvent.pointerDown(el, { button: 0, pointerId: 1 });
    await waitFor(() => expect(label()).toBe("Listening"));
    await later(320);
    letsGo(el);
    await later();
    expect(holds()).toEqual(["talk_hold true", does === "drops" ? "talk_hold false drops" : "talk_hold false"]);
  });

  it("sends nothing when the touch is taken away before the app is said to be covered", async () => {
    const el = await held();
    fireEvent.pointerDown(el, { button: 0, pointerId: 1 });
    await later(320);
    fireEvent.pointerCancel(el, { pointerId: 1 });
    fireEvent.blur(window);
    await later();
    expect(holds()).toEqual(["talk_hold true", "talk_hold false drops"]);
  });

  it("lets go when a call comes in", async () => {
    const el = await held();
    fireEvent.pointerDown(el, { button: 0, pointerId: 1 });
    await waitFor(() => expect(holds()).toHaveLength(1));
    await goesOn({ phase: "paused", microphone: "off", why: "phoneCall" });
    await later();
    expect(holds()).toEqual(["talk_hold true", "talk_hold false drops"]);
  });

  it("can’t be pressed until Desk can hear it", async () => {
    await held();
    const isOffered = () => !(button("Hold to talk") as HTMLButtonElement).disabled;
    expect(isOffered()).toBe(true);
    for (const phase of ["starting", "thinking", "speaking", "listening"] as const) {
      await goesOn({ phase, microphone: "off" });
      expect(isOffered()).toBe(false);
    }
    await goesOn({ phase: "starting", microphone: "on" });
    expect(isOffered()).toBe(false);
    await goesOn({ phase: "speaking", microphone: "on" });
    expect(isOffered()).toBe(true);
  });

  it("is on again by the next tap, once the native side let go by itself", async () => {
    const el = await held();
    const taps = (): void => {
      fireEvent.pointerDown(el, { button: 0, pointerId: 1 });
      fireEvent.pointerUp(el, { pointerId: 1 });
    };
    taps();
    await screen.findByRole("button", { name: "Tap to send" });
    await goesOn({ isHeld: false });
    taps();
    expect(await screen.findByRole("button", { name: "Tap to send" })).toBeDefined();
    expect(holds()).toEqual(["talk_hold true", "talk_hold true"]);
  });

  it("is said to be heard as they hold, whatever the agent does", async () => {
    await held();
    const asks = [{ what: "approval", words: "archive 12 emails" }] as const;
    await goesOn({ phase: "thinking", isHeld: true });
    expect(label()).toBe("Listening");
    await goesOn({ hears: true, asks: [...asks] });
    expect(label()).toBe("Hearing you");
    await goesOn({ isHeld: false });
    expect(label()).toBe("Desk is waiting for you");
  });

  it("shows what the native side has, not the finger", async () => {
    const el = await held();
    fireEvent.pointerDown(el, { button: 0, pointerId: 1 });
    await waitFor(() => expect(label()).toBe("Listening"));
    await goesOn({ isHeld: false });
    expect(label()).toBe("Press and hold to talk");
    expect(button("Hold to talk")).toBeDefined();
  });

  it("goes on by one press and off by another for who can’t hold", async () => {
    const el = await held();
    fireEvent.click(el, { detail: 0 });
    fireEvent.click(await screen.findByRole("button", { name: "Tap to send" }), { detail: 0 });
    await waitFor(() => expect(holds()).toEqual(["talk_hold true", "talk_hold false"]));
    fireEvent.click(await screen.findByRole("button", { name: "Hold to talk" }), { detail: 1 });
    await later();
    expect(holds()).toHaveLength(2);
  });

  it("stays on after a tap, as VoiceOver gives, and is sent by the next", async () => {
    const el = await held();
    const taps = (): void => {
      fireEvent.pointerDown(el, { button: 0, pointerId: 1 });
      fireEvent.pointerUp(el, { pointerId: 1 });
      fireEvent.lostPointerCapture(el, { pointerId: 1 });
      fireEvent.click(el, { detail: 0 });
    };
    taps();
    expect(await screen.findByRole("button", { name: "Tap to send" })).toBeDefined();
    expect(holds()).toEqual(["talk_hold true"]);
    taps();
    expect(await screen.findByRole("button", { name: "Hold to talk" })).toBeDefined();
    expect(holds()).toEqual(["talk_hold true", "talk_hold false"]);
  });

  it("goes by the first finger alone", async () => {
    const el = await held();
    fireEvent.pointerDown(el, { button: 0, pointerId: 1 });
    await later(320);
    fireEvent.pointerDown(el, { button: 0, pointerId: 2 });
    fireEvent.pointerUp(el, { pointerId: 2 });
    await later();
    expect(holds()).toEqual(["talk_hold true"]);
    fireEvent.pointerUp(el, { pointerId: 1 });
    await later();
    expect(holds()).toEqual(["talk_hold true", "talk_hold false"]);
  });

  it("lets go of a second press though what is heard is still of the first", async () => {
    const el = await held();
    const asked: unknown[] = [];
    answers("talk_asks", async (_, { asks }) => void asked.push((asks as { on: boolean }[]).at(-1)!.on));
    const down = () => fireEvent.pointerDown(el, { button: 0, pointerId: 1 });
    const up = () => fireEvent.pointerUp(el, { pointerId: 1 });
    down();
    await later(320);
    up();
    down();
    await goesOn({ isHeld: true });
    await goesOn({ isHeld: false });
    await goesOn({ isHeld: true });
    await later(320);
    up();
    expect(asked).toEqual([true, false, true, false]);
  });

  it("lets go though the press was never answered", async () => {
    const el = await held();
    answers("talk_asks", (really, { asks }) => ((asks as { on: boolean }[]).at(-1)!.on ? really().then(() => never) : really()));
    fireEvent.pointerDown(el, { button: 0, pointerId: 1 });
    await later(320);
    fireEvent.pointerUp(el, { pointerId: 1 });
    await later();
    expect(native.talk!.isHeld).toBe(false);
  });
});
