import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computer, need, nobody, says, session, tells } from "../dev/data";
import { SharedHub, type Person } from "../dev/hub";
import { StubNative } from "../dev/native";
import type { Need, Session } from "../../src/hub/types";
import type { Computer } from "./native";

let native: StubNative;
let stop: () => void;

const LINE = "/api/desk/sessions/one/line";

const open = async (): Promise<void> => {
  const [{ App }, { listenToComputers }, { followDesks }, { restoreTheme }, { listenToWorkspaces }] = await Promise.all([
    import("./App"),
    import("./computers"),
    import("./live"),
    import("./theme"),
    import("./workspaces"),
  ]);
  restoreTheme();
  stop = followDesks();
  await Promise.all([listenToComputers(), listenToWorkspaces()]);
  await act(async () => void render(<App />));
};

const hubOf = (person: Partial<Person>, over: Partial<Computer> = {}): SharedHub => {
  const hub = new SharedHub({ sam: { ...nobody(), ...person } });
  native.add(computer("mac", { mayRun: true, ...over }), hub.as("sam"));
  return hub;
};

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const page = () => within(document.querySelector<HTMLElement>(".over")!);
const press = (name: string | RegExp): boolean => fireEvent.click(page().getByRole("button", { name }));
/** Presses what is done on the computer, and hears what came of it. */
const does = async (name: string | RegExp): Promise<void> => {
  await act(async () => void press(name));
  await pass(20);
};
/** Presses an answer once it has stood still. */
const answer = async (name: string | RegExp): Promise<void> => {
  await page().findByRole("button", { name });
  await pass(700);
  await does(name);
};
const field = () => page().getByRole("textbox");
const send = async (text: string): Promise<void> => {
  fireEvent.change(field(), { target: { value: text } });
  await does("Send");
};
const rows = (hub: SharedHub, id = "one"): string[] => (hub.people.sam!.lines[id] ?? []).map((m) => m.text);
const posts = (path: string): unknown[] => native.asked.filter((a) => a.method === "POST" && a.path === path).map((a) => a.body);
const told = (): string[] => [...document.querySelectorAll(".over .outgoing")].map((o) => [...o.children].map((c) => c.textContent).join("|"));

/** Opens the session `over` says, with what waits on the person. */
const inSession = async (over: Partial<Session> = {}, person: Partial<Person> = {}, on: Partial<Computer> = {}): Promise<SharedHub> => {
  const hub = hubOf({ sessions: [session("one", over)], ...person }, on);
  await open();
  const { push } = await import("./nav");
  await screen.findByRole("navigation");
  await pass(50);
  act(() => push({ page: "session", computer: "mac", id: "one" }));
  await pass(50);
  return hub;
};

const asks = (id: string, over: Partial<Need> = {}): Need =>
  need(id, { kind: "question", who: { kind: "session", id: "one", name: "one", engine: "claude" }, ask: "Which one?", answer: { kind: "reply" }, ...over });

const toNeed = async (): Promise<void> => {
  fireEvent.click(within(await screen.findByRole("navigation")).getByRole("button", { name: /Needs you/ }));
  await pass(700);
  fireEvent.click(await screen.findByRole("button", { name: "Answer it" }));
  await pass(50);
};

/** The app again, with what it kept. */
const again = async (): Promise<void> => {
  cleanup();
  stop();
  vi.resetModules();
  await open();
};

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(() => performance.now());
  native = new StubNative().install();
});
afterEach(() => {
  cleanup();
  stop?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("writing to a session", () => {
  it("shows what was written until the conversation does", async () => {
    const hub = await inSession();
    await send(" Go on ");
    expect(posts(LINE)).toEqual([{ text: "Go on", when: "queue" }]);
    expect(told()).toEqual(["Go on|Waiting to go in"]);
    expect(field()).toHaveProperty("value", "");
    const row = hub.people.sam!.lines.one![0]!;
    act(() => void hub.tellLine("sam", "one", { ...row, delivery: "delivered", deliveredAt: new Date().toISOString() }));
    await pass(20);
    expect(told()).toEqual(["Go on|Sent"]);
    act(() => hub.change("sam", () => ({ talks: { one: [says("a", "person", "Go on")] } })));
    await pass(21_000);
    expect(told()).toEqual([]);
    expect(page().getAllByText("Go on")).toHaveLength(1);
  });

  it("waits for a working session’s turn, or goes in now", async () => {
    const hub = await inSession({ state: "working" });
    await send("Look at the tests");
    expect(told()).toEqual(["Look at the tests|Waiting for it to finish its turn|Send now"]);
    await does("Send now");
    expect(posts("/api/desk/line/one-line-0/now")).toHaveLength(1);
    expect(told()).toEqual(["Look at the tests|Sent now: it reads this with its next tool call"]);
    expect(rows(hub)).toHaveLength(1);
  });

  it("finds a message whose answer was lost, and sends it once", async () => {
    const hub = await inSession({}, { lines: { one: [tells("old", "one", "Go on", { delivery: "delivered" })] } });
    hub.tells.push("keptButLost");
    await send("Go on");
    await pass(6_000);
    expect(told()).toEqual(["Go on|Waiting to go in"]);
    expect(rows(hub)).toEqual(["Go on", "Go on"]);
    expect(posts(LINE)).toHaveLength(1);
  });

  it("leaves one that was lost to the person", async () => {
    const hub = await inSession();
    hub.tells.push("lost");
    await send("Go on");
    expect(told()).toEqual(["Go on|Seeing whether it arrived…"]);
    await pass(3_000);
    expect(told()).toEqual(["Go on|Seeing whether it arrived…"]);
    await pass(3_000);
    expect(told()).toEqual(["Go on|Not sent: Your computer doesn’t have it.|Try again|Don’t send"]);
    await pass(60_000);
    expect(posts(LINE)).toHaveLength(1);
    await does("Try again");
    expect(rows(hub)).toEqual(["Go on"]);
    expect(posts(LINE)).toHaveLength(2);
  });

  it("looks before it goes again, should the lost one have come late", async () => {
    const hub = await inSession();
    hub.tells.push("lost");
    await send("Go on");
    await pass(6_000);
    await act(async () => void hub.tellLine("sam", "one", tells("late", "one", "Go on")));
    await does("Try again");
    expect(rows(hub)).toEqual(["Go on"]);
    expect(posts(LINE)).toHaveLength(1);
  });

  it("sees to what was on its way as the app closed, and sends nothing twice", async () => {
    const hub = await inSession();
    let let_go = (): void => undefined;
    hub.holds.set(`POST ${LINE}`, new Promise((resolve) => (let_go = resolve)));
    await send("Go on");
    expect(rows(hub)).toEqual(["Go on"]);
    await again();
    let_go();
    await pass(6_000);
    fireEvent.click(await screen.findByText("one"));
    await pass(50);
    expect(posts(LINE)).toHaveLength(1);
    expect(told()).toEqual(["Go on|Waiting to go in"]);
    expect(JSON.parse(native.saved.get("mac/line")!)).toEqual([]);
  });

  it("sends the same words twice when they are written twice, in order", async () => {
    const hub = await inSession();
    await send("Go on");
    await send("Go on");
    await send("Then stop");
    expect(rows(hub)).toEqual(["Go on", "Go on", "Then stop"]);
  });

  it("holds the next while one is the person’s to settle", async () => {
    const hub = await inSession();
    hub.tells.push({ status: 409, body: { error: "This session has ended." } });
    await send("One");
    await send("Two");
    expect(told()).toEqual(["One|Not sent: This session has ended.|Try again|Don’t send", "Two|Waiting for the one above|Don’t send"]);
    await act(async () => void page().getAllByRole("button", { name: "Don’t send" })[0]!.click());
    expect(rows(hub)).toEqual(["Two"]);
  });

  it("keeps what is written while its computer is away, and sends it once that is back", async () => {
    const hub = await inSession();
    act(() => native.set("mac", { link: "asleep" }));
    await pass(20);
    await send("Go on");
    expect(told()).toEqual(["Go on|Waiting to send: it goes when Sam’s MacBook is back|Don’t send"]);
    act(() => native.set("mac", { link: "online" }));
    await pass(100);
    expect(rows(hub)).toEqual(["Go on"]);
  });

  it("says that a computer too old takes none", async () => {
    const hub = await inSession();
    hub.fails.set(`GET ${LINE}`, { status: 403, body: { error: "This phone can't do that.", code: "phone_not_allowed" } });
    await send("Go on");
    expect(told()[0]).toContain("Not sent: Update Desk on your computer to write to a session from here.");
  });

  it.each([
    ["one that ended", { state: "closed" as const, live: false }, {}, "This session has ended."],
    ["one of another terminal", { origin: "external" as const }, {}, "This session runs in another terminal on Sam’s MacBook, so Desk can’t write to it."],
    ["any, where the phone may not run things", {}, { mayRun: false }, "This phone may not run things on Sam’s MacBook, so it can’t write to its sessions. Turn that on in Desk there: Settings, then Phones."],
  ])("has nowhere to write to %s", async (_, over, on, words) => {
    await inSession(over, {}, on);
    expect(page().getByText(words)).toBeTruthy();
    expect(page().queryByRole("textbox")).toBeNull();
  });

  it("starts one again that isn’t running", async () => {
    const hub = await inSession({ state: "stopped", live: false, cliSessionId: "c" });
    await send("Go on");
    expect(told()).toEqual(["Go on|Held: it gets this when it runs again"]);
    await does("Start it again");
    expect(hub.people.sam!.sessions[0]!.live).toBe(true);
    expect(page().queryByRole("button", { name: "Start it again" })).toBeNull();
  });

  it("shows nothing that others wrote on its line", async () => {
    await inSession({}, { lines: { one: [tells("a", "one", "from the boss", { from: { kind: "manager", id: "desk", name: "Desk" } }), tells("b", "one", "mine")] } });
    expect(told()).toEqual(["mine|Waiting to go in"]);
  });
});

describe("stopping a session", () => {
  const stops = () => page().queryByRole("button", { name: "Stop one" });

  it("ends its turn, once the person said so", async () => {
    const hub = await inSession({ state: "working" });
    press("Stop one");
    expect(posts("/api/desk/sessions/one/interrupt")).toHaveLength(0);
    await does("Stop");
    expect(posts("/api/desk/sessions/one/interrupt")).toHaveLength(1);
    expect(hub.people.sam!.sessions[0]!.state).toBe("done");
    expect(stops()).toBeNull();
  });

  it("isn’t offered of one that is idle", async () => {
    await inSession();
    expect(stops()).toBeNull();
  });

  it("isn’t offered while a request waits for its own answer", async () => {
    await inSession({ state: "blocked", pending: { id: "p", tool: "Bash", detail: "ls", since: "", answerable: true } });
    expect(stops()).toBeNull();
  });

  it("closes a question of its terminal, to be answered in words", async () => {
    const pending = { id: "p", tool: "Question", detail: "Which one?", since: "", answerable: true };
    const at = { kind: "session", sessionId: "one", approvalId: "p" } as const;
    const hub = await inSession({ state: "blocked", pending }, { needs: [asks("wait:t:p", { options: ["A", "B"], answer: { kind: "decide", at } })] });
    expect(page().getByText("Stop it, then answer in your own words.")).toBeTruthy();
    press("Stop one");
    await does("Stop");
    const asked = native.asked.filter((a) => a.method === "POST").map((a) => a.path);
    expect(asked.slice(-2)).toEqual(["/api/desk/needs/decide", "/api/desk/sessions/one/interrupt"]);
    await send("B, please");
    expect(rows(hub)).toEqual(["B, please"]);
  });

  it("says when it couldn’t", async () => {
    const hub = await inSession({ state: "working" });
    hub.fails.set("POST /api/desk/sessions/one/interrupt", { status: 409, body: { error: "It asks something first." } });
    press("Stop one");
    await does("Stop");
    expect(page().getByRole("alert").textContent).toBe("It asks something first.");
  });
});

describe("answering what a session asks", () => {
  const LINES = "/api/desk/line/q/answer";

  it("gives an option of a question on its line, once", async () => {
    const hub = hubOf({ sessions: [session("one")], needs: [asks("line:q", { options: ["Red", "Blue"] })] });
    await open();
    await toNeed();
    await page().findByRole("button", { name: "Blue" });
    await pass(700);
    act(() => {
      press("Blue");
      press("Blue");
    });
    await pass(100);
    expect(posts(LINES)).toEqual([{ text: "Blue" }]);
    expect(rows(hub)).toEqual(["Blue"]);
    expect(document.querySelector(".over")).toBeNull();
  });

  it("takes no tap on an option that only just came", async () => {
    hubOf({ sessions: [session("one")], needs: [asks("line:q", { options: ["Red"] })] });
    await open();
    await toNeed();
    press("Red");
    await pass(100);
    expect(posts(LINES)).toEqual([]);
  });

  it("gives words of the person’s own, only as they send them", async () => {
    hubOf({ sessions: [session("one")], needs: [asks("line:q", { options: ["Red"] })] });
    await open();
    await toNeed();
    fireEvent.change(field(), { target: { value: "Green" } });
    await pass(1_000);
    expect(posts(LINES)).toEqual([]);
    await does("Send");
    expect(posts(LINES)).toEqual([{ text: "Green" }]);
  });

  it("keeps the words when the question changes under them, and gives them to no other", async () => {
    const hub = hubOf({ sessions: [session("one")], needs: [asks("line:q")] });
    await open();
    await toNeed();
    fireEvent.change(field(), { target: { value: "Green" } });
    act(() => hub.change("sam", ({ needs }) => ({ needs: needs.map((n) => ({ ...n, ask: "Which size?" })) })));
    await waitFor(() => expect(page().getByRole("alert").textContent).toBe("This changed while you had it open."));
    expect(page().queryByRole("textbox")).toBeNull();
    await answer("Show it as it is now");
    expect(field()).toHaveProperty("value", "Green");
    expect(posts(LINES)).toEqual([]);
  });

  it("says that it was answered elsewhere", async () => {
    const hub = hubOf({ sessions: [session("one")], needs: [asks("line:q", { options: ["Red"] })] });
    await open();
    await toNeed();
    hub.tells.push({ status: 409, body: { error: "Already answered." } });
    await answer("Red");
    expect(screen.getByText("That was already answered.")).toBeTruthy();
  });

  it("says when there is more to it than shows", async () => {
    hubOf({ sessions: [session("one")], needs: [asks("line:q")], lines: { one: [tells("q", "one", "", { kind: "ask", details: "All about it" })] } });
    await open();
    await toNeed();
    expect(await page().findByText(/There’s more to this question/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("All about it");
  });

  it("dismisses one", async () => {
    const hub = hubOf({ sessions: [session("one")], needs: [asks("line:q")] });
    await open();
    await toNeed();
    await answer("Dismiss");
    expect(hub.people.sam!.needs).toEqual([]);
    expect(rows(hub)).toEqual([]);
  });

  it("writes to a session that ended its turn asking, and shows it there", async () => {
    const hub = hubOf({ sessions: [session("one", { state: "asking" })], needs: [asks("question:t", { options: ["Red", "Blue"] })] });
    await open();
    await toNeed();
    await answer("Red");
    await pass(50);
    expect(rows(hub)).toEqual(["Red"]);
    expect(page().getByRole("heading", { name: "one" })).toBeTruthy();
    expect(told()).toEqual(["Red|Waiting to go in"]);
  });

  it("isn’t answered again while the first answer is unsettled", async () => {
    const hub = await inSession({ state: "asking" }, { needs: [asks("question:t", { options: ["Red", "Blue"] })] });
    hub.tells.push("lost");
    await answer("Red");
    expect(page().queryByRole("button", { name: "Blue" })).toBeNull();
    await pass(6_000);
    expect(page().queryByRole("button", { name: "Blue" })).toBeNull();
    await does("Don’t send");
    expect(await page().findByRole("button", { name: "Blue" })).toBeTruthy();
  });

  it("is answered by what is written in the session", async () => {
    const hub = await inSession({ state: "asking" }, { needs: [asks("question:t")] });
    expect(field().getAttribute("aria-label")).toBe("Answer one");
    await send("Green");
    expect(rows(hub)).toEqual(["Green"]);
    expect(field().getAttribute("aria-label")).toBe("Message one");
  });

  it("gives an option from the session’s page", async () => {
    await inSession({}, { needs: [asks("line:q", { options: ["Red"] })] });
    expect(page().getByRole("button", { name: "Answer in your own words" })).toBeTruthy();
    await answer("Red");
    expect(posts(LINES)).toEqual([{ text: "Red" }]);
  });

  it("starts nothing where the phone may not run things, and still takes an option", async () => {
    await inSession({}, { needs: [asks("line:q", { options: ["Red"] })] }, { mayRun: false });
    expect(page().queryByRole("textbox")).toBeNull();
    await answer("Red");
    expect(posts(LINES)).toEqual([{ text: "Red" }]);
  });

  it("offers no answer that would start a session where the phone may not", async () => {
    await inSession({ state: "asking" }, { needs: [asks("question:t", { options: ["Red"] })] }, { mayRun: false });
    expect(page().queryByRole("button", { name: "Red" })).toBeNull();
    expect(page().queryByRole("textbox")).toBeNull();
  });
});
