import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computer, need, nobody, says, session, tells } from "../dev/data";
import { SharedHub, type Person } from "../dev/hub";
import { StubNative } from "../dev/native";
import type { Need, Session } from "../../src/hub/types";
import type { Computer } from "./native";

// Each loads the whole app anew.
vi.setConfig({ testTimeout: 20_000 });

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
const STAYS = "What’s typed in its terminal stays there, unsent.";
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
  // What waits longer than a day is folded away: the needs below are of this time.
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2026-12-26T09:05:00Z") });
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

describe("a lost message that shows up after all", () => {
  const appears = (hub: SharedHub, id: string) => act(async () => void hub.tellLine("sam", "one", tells(id, "one", "Go on", { at: new Date(Date.now() + hub.ahead).toISOString() })));
  const lost = async (): Promise<SharedHub> => {
    const hub = await inSession();
    hub.tells.push("lost");
    await send("Go on");
    await pass(6_000);
    return hub;
  };
  const free = (hub: SharedHub): void => {
    expect(rows(hub)).toEqual(["Go on", "Next"]);
    expect(JSON.parse(native.saved.get("mac/line")!)).toEqual([]);
  };

  it("lets the next go, when it comes late", async () => {
    const hub = await lost();
    await appears(hub, "late");
    await send("Next");
    await pass(6_000);
    free(hub);
  });

  it("lets the next go as soon as it’s heard of", async () => {
    const hub = await lost();
    await send("Next");
    const { heardLine } = await import("./tell");
    const late = tells("late", "one", "Go on", { at: new Date(Date.now() + hub.ahead).toISOString() });
    hub.people.sam!.lines.one = [late];
    act(() => heardLine("mac", late));
    await pass(20);
    free(hub);
  });

  it("lets go what was written before it came", async () => {
    const hub = await lost();
    await send("Next");
    await appears(hub, "late");
    await pass(6_000);
    free(hub);
  });

  it("lets the next go, when the same words come from elsewhere minutes later", async () => {
    const hub = await lost();
    await pass(180_000);
    await appears(hub, "mac");
    await send("Next");
    await pass(6_000);
    free(hub);
  });

  it("frees a phone that is stuck already, as it reads the messages again", async () => {
    const hub = hubOf({ sessions: [session("one")], lines: { one: [tells("late", "one", "Go on")] } });
    const at = new Date(Date.now() - 60_000).toISOString();
    native.saved.set("mac/line", JSON.stringify([
      { id: "a", agent: "one", text: "Go on", at, state: "refused", tried: true, triedAt: at, left: at, before: [], why: "Your computer doesn’t have it." },
      { id: "b", agent: "one", text: "Next", at, state: "waiting", tried: false },
    ]));
    await open();
    fireEvent.click(await screen.findByText("one"));
    await pass(6_000);
    free(hub);
  });

  it("frees the queue, when Try again was pressed while the computer was away", async () => {
    const hub = await lost();
    await appears(hub, "late");
    await send("Next");
    act(() => native.set("mac", { link: "asleep" }));
    await pass(100);
    await again();
    fireEvent.click(await screen.findByText("one"));
    await pass(50);
    // Of the message, not the computer's own card, which has one too.
    const old = document.querySelector<HTMLElement>(".over .outgoing .link");
    if (old?.textContent === "Try again") await act(async () => void fireEvent.click(old));
    await pass(50);
    act(() => native.set("mac", { link: "online" }));
    await pass(6_000);
    free(hub);
  });

  it("frees a session whose page isn’t open, once its computer is reached", async () => {
    const hub = await lost();
    await send("Next");
    act(() => native.set("mac", { link: "asleep" }));
    await pass(100);
    hub.people.sam!.lines.one = [tells("late", "one", "Go on", { at: new Date(Date.now() + hub.ahead).toISOString() })];
    await again();
    act(() => native.set("mac", { link: "online" }));
    await pass(6_000);
    free(hub);
  });

  it("looks again, when its computer has it only after it was looked for", async () => {
    const hub = await lost();
    await send("Next");
    act(() => native.set("mac", { link: "asleep" }));
    await pass(100);
    act(() => native.set("mac", { link: "online" }));
    await pass(1_000);
    expect(rows(hub)).toEqual([]);
    await appears(hub, "late");
    await pass(6_000);
    free(hub);
  });
});

describe("writing to a session", () => {
  it("shows what was written until the conversation does", async () => {
    const hub = await inSession();
    expect(page().queryByRole("button", { name: "Add a photo or file" })).toBeNull();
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

  describe("where its computer keeps a message’s id", () => {
    const inNamed = async (): Promise<SharedHub> => {
      const hub = hubOf({ sessions: [session("one")] });
      hub.features.add("desk.line.ids");
      await open();
      fireEvent.click(await screen.findByText("one"));
      await pass(50);
      return hub;
    };
    const ids = () => posts(LINE).map((b) => (b as { id?: string }).id);

    it.each(["lost", "keptButLost"] as const)("sends one again by itself, and has it there once (%s)", async (how) => {
      const hub = await inNamed();
      hub.tells.push(how);
      await send("Go on");
      await pass(6_000);
      expect(rows(hub)).toEqual(["Go on"]);
      expect(new Set(ids()).size).toBe(1);
      expect(told()).toEqual(["Go on|Waiting to go in"]);
    });

    it("waits for its computer to say that it does, once it’s reached again", async () => {
      const hub = await inNamed();
      const { useLive } = await import("./live");
      const says = (lineIds: boolean | null) => act(() => useLive.setState(({ fresh }) => ({ fresh: { ...fresh, mac: { ...fresh.mac!, lineIds } } })));
      hub.tells.push("lost");
      await send("Go on");
      says(null);
      await pass(3_000);
      expect(told()).toEqual(["Go on|Seeing whether it arrived…"]);
      expect(posts(LINE)).toHaveLength(1);
      says(true);
      await pass(6_000);
      expect(rows(hub)).toEqual(["Go on"]);
    });

    const written = (): void => void native.saved.set("mac/line", JSON.stringify([{ id: "a", agent: "one", text: "Go on", at: new Date().toISOString(), state: "waiting", tried: false }]));

    it("goes with its id though the app only just opened, once its computer has said what it can do", async () => {
      const hub = hubOf({ sessions: [session("one")] });
      hub.features.add("desk.line.ids");
      hub.silent = true;
      written();
      await open();
      await pass(2_000);
      expect(posts(LINE)).toEqual([]);
      act(() => hub.speak());
      await pass(50);
      expect(posts(LINE)).toEqual([{ text: "Go on", when: "queue", id: "a" }]);
    });

    it("goes as to an older one, where its computer doesn’t say in time", async () => {
      const hub = hubOf({ sessions: [session("one")] });
      hub.silent = true;
      written();
      await open();
      await pass(6_000);
      expect(posts(LINE)).toEqual([{ text: "Go on", when: "queue" }]);
      expect(rows(hub)).toEqual(["Go on"]);
    });

    /** Reaches its computer again, which says nothing of what it can do. */
    const unsaid = async (hub: SharedHub): Promise<void> => {
      act(() => native.set("mac", { link: "asleep" }));
      await pass(50);
      hub.silent = true;
      act(() => native.set("mac", { link: "online" }));
    };

    it("goes under its id again, and once, to a computer that says nothing any more", async () => {
      const hub = await inNamed();
      hub.tells.push("lost", "lost");
      await send("Go on");
      await unsaid(hub);
      await pass(20_000);
      expect(new Set(ids()).size).toBe(1);
      expect(ids().length).toBeGreaterThan(1);
      const [id] = ids() as string[];
      await act(async () => void hub.tellLine("sam", "one", tells(id!, "one", "Go on")));
      await pass(6_000);
      expect(rows(hub)).toEqual(["Go on"]);
      expect(told()).toEqual(["Go on|Waiting to go in"]);
    });

    it("isn’t given back, nor what is behind it, where its computer says so late", async () => {
      const hub = await inNamed();
      hub.tells.push("lost");
      await send("Go on");
      hub.fails.set(`POST ${LINE}`, { status: 503, body: { error: "Restarting." } });
      await unsaid(hub);
      await pass(8_000);
      await send("Next");
      hub.fails.clear();
      act(() => hub.speak());
      await pass(6_000);
      expect(rows(hub)).toEqual(["Go on", "Next"]);
    });

    it("is looked for, by a computer that came to say that it keeps none", async () => {
      const hub = await inNamed();
      hub.tells.push("lost");
      await send("Go on");
      await unsaid(hub);
      hub.features.delete("desk.line.ids");
      act(() => hub.speak());
      await pass(6_000);
      expect(posts(LINE)).toHaveLength(1);
      expect(told()).toEqual([expect.stringContaining("Not sent")]);
    });

    it("goes under the same id by Try again, once it may have arrived", async () => {
      const hub = await inNamed();
      hub.tells.push("lost", { status: 409, body: { error: "Not now." } });
      await send("Go on");
      await pass(6_000);
      expect(told()).toEqual([expect.stringContaining("Go on|Not sent: Not now.")]);
      hub.people.sam!.lines.one = [tells((ids() as string[])[0]!, "one", "Go on")];
      await does("Try again");
      expect(new Set(ids()).size).toBe(1);
      expect(rows(hub)).toEqual(["Go on"]);
    });

    it("isn’t taken for refused, as an answer that arrived while it was looked for", async () => {
      const hub = await inNamed();
      act(() => hub.change("sam", () => ({ needs: [asks("question:t")] })));
      await pass(50);
      hub.tells.push("lost");
      await send("Yes");
      let release = (): void => undefined;
      hub.holds.set(`GET ${LINE}`, new Promise((resolve) => (release = resolve)));
      await pass(6_000);
      hub.people.sam!.lines.one = [tells((ids() as string[])[0]!, "one", "Yes")];
      hub.people.sam!.needs = [];
      hub.holds.clear();
      release();
      await pass(100);
      expect(told()).toEqual(["Yes|Waiting to go in"]);
      expect(rows(hub)).toEqual(["Yes"]);
    });

    it("isn’t fooled by the same words from elsewhere", async () => {
      const hub = await inNamed();
      hub.tells.push("lost");
      await send("Go on");
      act(() => void hub.tellLine("sam", "one", tells("mac", "one", "Go on", { at: new Date(Date.now() + hub.ahead).toISOString() })));
      await pass(6_000);
      expect(rows(hub)).toEqual(["Go on", "Go on"]);
    });

    it("sends one that was turned away as another", async () => {
      const hub = await inNamed();
      hub.tells.push({ status: 409, body: { error: "You took this message back.", code: "line_took_back" } });
      await send("Go on");
      await does("Try again");
      expect(new Set(ids()).size).toBe(2);
      expect(rows(hub)).toEqual(["Go on"]);
    });

    it.each(["question:t@1", "stalled:one"])("says which question it answers, and nothing of one later (%s)", async (id) => {
      const since = "2026-12-26T09:00:00.123456Z";
      const hub = await inNamed();
      act(() => hub.change("sam", () => ({ needs: [asks(id, { since })] })));
      await pass(50);
      await send("Yes");
      expect(posts(LINE)).toEqual([{ text: "Yes", when: "queue", id: expect.any(String), need: id, since: "2026-12-26T09:00:00.123Z" }]);
      act(() => hub.change("sam", () => ({ needs: [] })));
      await send("Go on");
      expect(posts(LINE)[1]).toEqual({ text: "Go on", when: "queue", id: expect.any(String) });
    });

    it("says so when its computer has it asking something else by then", async () => {
      const hub = await inNamed();
      act(() => hub.change("sam", () => ({ needs: [asks("question:t")] })));
      await pass(50);
      hub.tells.push({ status: 409, body: { error: "It moved on.", code: "phone_request_changed" } });
      await send("Yes");
      expect(rows(hub)).toEqual([]);
      expect(told()).toEqual(["Yes|Not sent: It isn’t asking that any more.|Change it|Don’t send"]);
    });
  });

  it("leaves one that was lost to the person", async () => {
    const hub = await inSession();
    hub.tells.push("lost");
    await send("Go on");
    expect(told()).toEqual(["Go on|Seeing whether it arrived…"]);
    await pass(3_000);
    expect(told()).toEqual(["Go on|Seeing whether it arrived…"]);
    await pass(3_000);
    expect(told()).toEqual(["Go on|Not sent: Your computer doesn’t have it.|Try again|Change it|Don’t send"]);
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
    hub.people.sam!.lines.one = [tells("late", "one", "Go on")];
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
    expect(told()).toEqual(["One|Not sent: This session has ended.|Try again|Change it|Don’t send", "Two|Waiting for the one above|Don’t send"]);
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

  it("doesn’t take the same words from elsewhere for its own", async () => {
    const hub = await inSession();
    hub.ahead = 3_600_000;
    await act(async () => hub.change("sam", () => ({})));
    await pass(50);
    hub.tells.push("lost");
    await send("Go on");
    const from = (ms: number) => new Date(Date.now() + hub.ahead + ms).toISOString();
    act(() => void hub.tellLine("sam", "one", tells("mac", "one", "Go on", { at: from(-10_000) })));
    await pass(6_000);
    expect(told().at(-1)).toContain("Go on|May already have been sent: This phone can’t tell whether your computer has it.");
  });

  it("takes nothing written later for one that was turned away", async () => {
    const hub = await inSession();
    hub.tells.push({ status: 409, body: { error: "This session has ended." } });
    await send("Go on");
    act(() => void hub.tellLine("sam", "one", tells("mac", "one", "Go on")));
    await does("Try again");
    expect(posts(LINE)).toHaveLength(2);
    expect(rows(hub)).toEqual(["Go on", "Go on"]);
  });

  it("says that it can’t tell where its computer’s answer doesn’t go back far enough", async () => {
    const hub = await inSession();
    hub.tells.push("lost");
    await send("Go on");
    await pass(2_000);
    const later = Array.from({ length: 200 }, (_, i) => tells(`l${i}`, "one", `${i}`, { delivery: "delivered" }));
    act(() => hub.change("sam", () => ({ lines: { one: later } })));
    await pass(6_000);
    expect(told()).toEqual(["Go on|May already have been sent: This phone can’t tell whether your computer has it.|Send again|Leave it"]);
  });

  it("finds what was lost in a session that ended and was opened again meanwhile", async () => {
    const hub = await inSession();
    hub.tells.push("keptButLost");
    await send("Go on");
    act(() => hub.change("sam", ({ sessions }) => ({ sessions: sessions.map((s) => ({ ...s, state: "closed" as const, live: false })) })));
    await pass(1_000);
    act(() => hub.change("sam", ({ sessions }) => ({ sessions: sessions.map((s) => ({ ...s, state: "idle" as const, live: true })) })));
    await pass(6_000);
    expect(posts(LINE)).toHaveLength(1);
    expect(rows(hub)).toEqual(["Go on"]);
    expect(told()).toEqual(["Go on|Waiting to go in"]);
  });

  it("gives words that weren’t sent back to be changed", async () => {
    const hub = await inSession();
    hub.tells.push({ status: 409, body: { error: "Not now." } });
    await send("Go on");
    fireEvent.change(field(), { target: { value: "And then" } });
    await does("Change it");
    expect(told()).toEqual([]);
    expect(field()).toHaveProperty("value", "And then\n\nGo on");
    expect(posts(LINE)).toHaveLength(1);
  });

  it("keeps what is being written while the app is closed, until it’s sent", async () => {
    await inSession();
    fireEvent.change(field(), { target: { value: "Half a thought" } });
    await pass(1_100);
    await again();
    fireEvent.click(await screen.findByText("one"));
    await pass(50);
    expect(field()).toHaveProperty("value", "Half a thought");
    await does("Send");
    await again();
    fireEvent.click(await screen.findByText("one"));
    await pass(50);
    expect(field()).toHaveProperty("value", "");
  });

  it("says when there is more to what it asks than the page shows", async () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(500);
    await inSession({}, { needs: [asks("line:q", { options: ["Red"] })] });
    expect(page().getByText("Scroll this for the rest.")).toBeTruthy();
    const box = document.querySelector(".asked-here")!;
    box.scrollTop = 300;
    fireEvent.scroll(box);
    expect(page().getByText("That’s all it asks.")).toBeTruthy();
  });

  /** Writes "Go on", and has what the computer holds come only as the
   *  returned function is called. */
  const lookingFirst = async (hub: SharedHub): Promise<() => Promise<void>> => {
    let release = (): void => undefined;
    hub.holds.set(`GET ${LINE}`, new Promise((resolve) => (release = resolve)));
    await send("Go on");
    return async () => {
      release();
      await pass(50);
    };
  };

  it("sends nothing once the phone may not run things", async () => {
    const goOn = await lookingFirst(await inSession());
    act(() => native.set("mac", { mayRun: false }));
    await pass(20);
    await goOn();
    expect(posts(LINE)).toEqual([]);
  });

  it("sends nothing that was taken back while it looked", async () => {
    const goOn = await lookingFirst(await inSession());
    await does("Don’t send");
    await goOn();
    expect(posts(LINE)).toEqual([]);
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

  it.each([
    ["a request to allow in its terminal", "Bash", {}],
    ["its CLI’s own dialog", "Trust", {}],
    ["a plan", "Plan", { kind: "question" as const, options: ["Yes", "No"] }],
  ])("isn’t offered of %s", async (_, tool, over) => {
    const pending = { id: "p", tool, detail: "x", since: "", answerable: false };
    await inSession({ state: "blocked", pending }, { needs: [asks("wait:t:p", { kind: "approval", answer: { kind: "terminal" }, ...over })] });
    expect(stops()).toBeNull();
    expect(page().getByText("Answer it in its terminal on Sam’s MacBook.")).toBeTruthy();
  });

  const question = (id: string, over: Partial<Need> = {}) => ({
    pending: { id, tool: "Question", detail: "Which one?", since: "", answerable: true },
    need: asks(`wait:t:${id}`, { options: ["A", "B"], answer: { kind: "decide", at: { kind: "session", sessionId: "one", approvalId: id } }, ...over }),
  });

  it("ends no other question than the one the person saw", async () => {
    const [first, second] = [question("p"), question("p2")];
    const hub = await inSession({ state: "blocked", pending: first.pending }, { needs: [first.need] });
    press("Stop one");
    act(() => hub.change("sam", ({ sessions }) => ({ sessions: sessions.map((s) => ({ ...s, pending: second.pending })), needs: [second.need] })));
    await pass(50);
    expect(page().getByText("Which one?")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(native.asked.filter((a) => a.method === "POST")).toEqual([]);
  });

  it("asks anew once a turn became a question", async () => {
    const { pending, need: asked } = question("p");
    const hub = await inSession({ state: "working" }, { needs: [asked] });
    press("Stop one");
    act(() => hub.change("sam", ({ sessions }) => ({ sessions: sessions.map((s) => ({ ...s, state: "blocked" as const, pending })) })));
    await pass(50);
    expect(stops()).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stops nothing that a turn became before the computer’s answer was seen", async () => {
    await inSession({ state: "working" });
    const { stopSession, useTells } = await import("./tell");
    await act(() => stopSession("mac/one", "wait:t:p", undefined));
    expect(native.asked.filter((a) => a.method === "POST")).toEqual([]);
    expect(useTells.getState().problems["mac/one"]).toBe("It went on to something else meanwhile, so it wasn’t stopped.");
  });

  it("goes no further once the question couldn’t be closed", async () => {
    const { pending, need: asked } = question("p");
    const hub = await inSession({ state: "blocked", pending }, { needs: [asked] });
    hub.fails.set("POST /api/desk/needs/decide", { status: 409, body: { error: "already_answered" } });
    press("Stop one");
    await does("Stop");
    expect(posts("/api/desk/sessions/one/interrupt")).toEqual([]);
    expect(page().getByRole("alert").textContent).toBe("That was already answered.");
  });

  it("gives the focus back as its question is put away", async () => {
    await inSession({ state: "working" });
    const button = page().getByRole("button", { name: "Stop one" });
    button.focus();
    press("Stop one");
    expect(document.activeElement).not.toBe(button);
    fireEvent(screen.getByRole("dialog"), new Event("cancel"));
    await pass(20);
    expect(document.activeElement).toBe(button);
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

  it("leaves what a stopped session asks alone: its stop is answered in words only", async () => {
    const hub = hubOf({ sessions: [session("one", { state: "asking" })], needs: [asks("stalled:one", { options: ["Red"] })] });
    await open();
    await toNeed();
    expect(page().queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(page().queryByRole("button", { name: "Red" })).toBeNull();
    await send("Go on");
    expect(rows(hub)).toEqual(["Go on"]);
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

  it.each(["mcp", "elicitation"])("takes no words for what a terminal waits on (%s)", async (id) => {
    hubOf({ sessions: [session("one", { state: "blocked" })], needs: [asks(`wait:t:${id}`, { ask: "Allow it to read your mail?" })] });
    await open();
    fireEvent.click(within(await screen.findByRole("navigation")).getByRole("button", { name: /Needs you/ }));
    await pass(50);
    expect(screen.queryByRole("button", { name: "Answer it" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /Allow it to read your mail/ }));
    await pass(50);
    expect(page().queryByRole("textbox")).toBeNull();
    expect(page().getByText("Answer it in its terminal on Sam’s MacBook.")).toBeTruthy();
  });

  it("takes words for what a session stopped on", async () => {
    const hub = hubOf({ sessions: [session("one")], needs: [asks("stalled:one")] });
    await open();
    await toNeed();
    await send("Try the other one");
    expect(rows(hub)).toEqual(["Try the other one"]);
  });

  describe("what its terminal shows, where its computer has that answered", () => {
    const pending = { id: "p", tool: "Question", detail: "Which one?", since: "", answerable: true };
    const shown = asks("wait:t:p", { options: ["A", "B"], answer: { kind: "decide", at: { kind: "session", sessionId: "one", approvalId: "p" } } });
    const DIALOG = "/api/desk/sessions/one/questions/p";
    const ONE = { question: "Which one?", options: [{ label: "A", description: "The first" }, { label: "B" }], many: false, other: true };
    const TOO = { question: "Where to?", options: [{ label: "Here" }, { label: "There" }], many: true, other: true };
    const opened = async (asked: readonly (typeof ONE | typeof TOO)[], on: Partial<Computer> = {}): Promise<SharedHub> => {
      const hub = hubOf({ sessions: [session("one", { state: "blocked", pending })], needs: [shown] }, on);
      hub.features.add("desk.questions");
      if (asked.length) hub.dialogs.set("p", asked);
      await open();
      await toNeed();
      return hub;
    };

    it("takes an option of a single question in one tap", async () => {
      const hub = await opened([ONE]);
      expect(page().getByText("The first")).toBeTruthy();
      expect(page().getByText(STAYS)).toBeTruthy();
      press("B");
      await pass(20);
      expect(posts(DIALOG)).toEqual([]);
      await answer("B");
      expect(posts(DIALOG)).toEqual([{ answers: [{ options: [1], text: "" }] }]);
      expect(hub.people.sam!.needs).toEqual([]);
    });

    it("takes the person’s own words on their Send alone", async () => {
      await opened([ONE]);
      await send("Neither");
      expect(posts(DIALOG)).toEqual([{ answers: [{ options: [], text: "Neither" }] }]);
      await pass(1_500);
      expect(native.saved.get("mac/drafts")).not.toContain("Neither");
    });

    it("takes the answers of several together, once each has one", async () => {
      await opened([ONE, TOO]);
      expect(page().getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
      await answer("B");
      await answer(/^A/);
      await answer("There");
      await answer("Here");
      fireEvent.change(page().getAllByRole("textbox")[1]!, { target: { value: "and elsewhere" } });
      expect(posts(DIALOG)).toEqual([]);
      await answer("Send");
      expect(posts(DIALOG)).toEqual([{ answers: [{ options: [0], text: "" }, { options: [0, 1], text: "and elsewhere" }] }]);
    });

    it("takes options alone where the phone may not run things", async () => {
      await opened([ONE], { mayRun: false });
      expect(page().queryByRole("textbox")).toBeNull();
      await answer(/^A/);
      expect(posts(DIALOG)).toHaveLength(1);
    });

    it("is left to the computer where one takes words alone, and the phone may not run things", async () => {
      await opened([ONE, { ...ONE, question: "Why?", options: [] }], { mayRun: false });
      expect(page().getByText(/It takes an answer in words, which this phone may not give/)).toBeTruthy();
      expect(page().queryByRole("button", { name: "Send" })).toBeNull();
    });

    it("keeps the words written for one as an option of it is tried", async () => {
      await opened([ONE, TOO]);
      const own = () => page().getAllByRole("textbox")[0] as HTMLTextAreaElement;
      fireEvent.change(own(), { target: { value: "Neither" } });
      await answer("B");
      await answer("Here");
      expect(own().value).toBe("Neither");
      const isLeftOut = () => page().queryByText("Not sent while an option is picked") !== null;
      expect(isLeftOut()).toBe(true);
      fireEvent.focus(own());
      expect(isLeftOut()).toBe(false);
      expect(page().getByRole("button", { name: "B" }).getAttribute("aria-pressed")).toBe("false");
      await answer("B");
      fireEvent.change(own(), { target: { value: "Neither one" } });
      expect(page().getByRole("button", { name: "B" }).getAttribute("aria-pressed")).toBe("false");
      await answer("B");
      await answer("Send");
      expect(posts(DIALOG)).toEqual([{ answers: [{ options: [1], text: "" }, { options: [0], text: "" }] }]);
    });

    it("keeps what was picked and written while the computer is away, and the words as the app opens again", async () => {
      await opened([ONE, TOO]);
      const own = () => page().getAllByRole("textbox") as HTMLTextAreaElement[];
      fireEvent.change(own()[1]!, { target: { value: "and elsewhere" } });
      await answer("B");
      await answer("Here");
      expect(page().queryByText("Not sent while an option is picked")).toBeNull();
      act(() => native.set("mac", { link: "asleep" }));
      await pass(100);
      expect(page().getByRole("button", { name: "B" })).toHaveProperty("disabled", true);
      expect(page().getByRole("button", { name: "B" }).getAttribute("aria-pressed")).toBe("true");
      expect(own()[1]).toMatchObject({ value: "and elsewhere", disabled: true });
      act(() => native.set("mac", { link: "online" }));
      await pass(100);
      expect(page().getByRole("button", { name: "B" })).toMatchObject({ disabled: false });
      expect(page().getByRole("button", { name: "B" }).getAttribute("aria-pressed")).toBe("true");
      await pass(1_500);
      await again();
      await toNeed();
      expect(own()[1]!.value).toBe("and elsewhere");
    });

    it("stays up, locked, while its computer hasn’t said whether it can be answered here", async () => {
      const hub = await opened([ONE, TOO]);
      await answer("B");
      act(() => native.set("mac", { link: "asleep" }));
      await pass(50);
      hub.silent = true;
      act(() => native.set("mac", { link: "online" }));
      await pass(8_000);
      const picked = () => page().getByRole("button", { name: "B" });
      expect(picked()).toHaveProperty("disabled", true);
      expect(page().getByRole("status").textContent).toBe("Waiting to hear from Sam’s MacBook. You can answer once it’s there.");
      act(() => hub.speak());
      await pass(100);
      expect(page().queryByRole("status")).toBeNull();
      expect(picked()).toHaveProperty("disabled", false);
      expect(picked().getAttribute("aria-pressed")).toBe("true");
    });

    it("keeps the words for one while something else its session asks shows in front of it, or that can’t be read", async () => {
      const hub = await opened([ONE]);
      fireEvent.change(field(), { target: { value: "Neither" } });
      const shows = (now: Session["pending"], over: Partial<Person> = {}) => act(() => hub.change("sam", () => ({ sessions: [session("one", { state: "blocked", pending: now })], ...over })));
      shows({ ...pending, id: "other", tool: "Bash", detail: "ls" });
      await pass(61_500);
      shows(pending, { needs: [] });
      await pass(100);
      hub.fails.set("GET /api/desk/floor", { status: 500, body: { error: "Restarting." } });
      shows({ ...pending, id: "other", tool: "Bash", detail: "ls" });
      await pass(61_500);
      hub.fails.clear();
      shows(pending, { needs: [shown] });
      await pass(100);
      expect(field()).toHaveProperty("value", "Neither");
    });

    it("lets go of the words for one that was answered elsewhere", async () => {
      const hub = await opened([ONE]);
      fireEvent.change(field(), { target: { value: "Neither" } });
      await pass(1_500);
      expect(native.saved.get("mac/drafts")).toContain("Neither");
      act(() => hub.change("sam", () => ({ sessions: [session("one", { state: "working" })], needs: [] })));
      await pass(61_500);
      expect(native.saved.get("mac/drafts")).not.toContain("Neither");
    });

    const held = (hub: SharedHub): (() => void) => {
      let release = (): void => undefined;
      hub.holds.set(`POST ${DIALOG}`, new Promise((resolve) => (release = resolve)));
      return release;
    };
    const REFUSES = (code: string) => ({ status: 409, body: { error: code, code } });
    const OVER: Partial<Person> = { sessions: [session("one", { state: "idle" })], needs: [] };
    const toSession = async (): Promise<void> => {
      const { showSession } = await import("./nav");
      act(() => showSession("mac", "one"));
      await pass(100);
    };

    it("keeps an answer that wasn’t given while its terminal still has it open, for the next Send", async () => {
      const hub = await opened([ONE]);
      hub.tells.push(REFUSES("question_still_open"));
      await send("Neither");
      expect(page().getByText("The question is still open in its terminal, so your answer wasn’t given. Send it again, or answer it there.")).toBeTruthy();
      expect(field()).toHaveProperty("value", "Neither");
      await answer("Send");
      expect(posts(DIALOG)).toHaveLength(2);
      expect(hub.people.sam!.needs).toEqual([]);
      await pass(1_500);
      expect(native.saved.get("mac/drafts")).not.toContain("Neither");
    });

    it.each(["question_still_open", "question_in_terminal", "session_not_running"])("leaves words refused as %s in the session’s own box once their question closes, unsent", async (code) => {
      const hub = await opened([ONE]);
      hub.tells.push(REFUSES(code));
      await send("Neither");
      expect(page().getByRole("alert").textContent).toMatch(/wasn’t given|takes an answer/);
      expect(page().queryByText(STAYS)).toBeNull();
      expect(field()).toHaveProperty("value", "Neither");
      act(() => hub.change("sam", () => OVER));
      await pass(61_500);
      await toSession();
      expect(field()).toHaveProperty("value", "Neither");
      expect(posts(LINE)).toEqual([]);
    });

    it.each([
      ["session_not_running", "That session isn’t running any more, so your answer wasn’t given."],
      ["question_in_terminal", "That question is over now, and your answer wasn’t given."],
    ])("moves words refused as %s at once where their question is gone too", async (code, why) => {
      const hub = await opened([ONE]);
      const release = held(hub);
      hub.tells.push(REFUSES(code));
      await send("Neither");
      act(() => hub.change("sam", () => OVER));
      release();
      await pass(100);
      expect(screen.getByText(`${why} Your words are in the session’s message box, not sent.`)).toBeTruthy();
      await toSession();
      expect(field()).toHaveProperty("value", "Neither");
      expect(posts(LINE)).toEqual([]);
    });

    const UNKNOWN = "The connection dropped, so it isn’t known whether your answer was given.";

    it("leaves words nobody knows were given in the session’s box, and says so, where their question is gone", async () => {
      const hub = await opened([ONE]);
      const release = held(hub);
      hub.tells.push("lost");
      await send("Neither");
      act(() => hub.change("sam", () => OVER));
      release();
      await pass(100);
      expect(screen.getByText(`${UNKNOWN} Your words are in the session’s message box, not sent.`)).toBeTruthy();
      await toSession();
      expect(field()).toHaveProperty("value", "Neither");
      expect(posts(LINE)).toEqual([]);
    });

    it("says the same once a question whose answer was lost is seen to be gone later", async () => {
      const hub = await opened([ONE]);
      hub.tells.push("lost");
      await send("Neither");
      expect(page().getByRole("alert").textContent).toBe("Your computer didn’t say whether it got that. If this still waits, answer it again.");
      expect(field()).toHaveProperty("value", "Neither");
      const { useLive } = await import("./live");
      const heard: (string | null)[] = [];
      const stopHearing = useLive.subscribe(({ news }) => void heard.push(news));
      act(() => hub.change("sam", () => OVER));
      await pass(61_500);
      stopHearing();
      expect(heard).toContain(`${UNKNOWN} Your words are in the session’s message box, not sent.`);
      await toSession();
      expect(field()).toHaveProperty("value", "Neither");
      expect(posts(LINE)).toEqual([]);
    });

    it("says only that it isn’t known where an option was picked", async () => {
      const hub = await opened([ONE]);
      const release = held(hub);
      hub.tells.push("lost");
      await answer("B");
      act(() => hub.change("sam", () => OVER));
      release();
      await pass(100);
      expect(screen.getByText(UNKNOWN)).toBeTruthy();
    });

    it("locks the words that are on their way", async () => {
      const hub = await opened([ONE]);
      const release = held(hub);
      hub.tells.push(REFUSES("question_still_open"));
      await send("Neither");
      expect(field()).toHaveProperty("disabled", true);
      release();
      await pass(100);
      expect(field()).toHaveProperty("disabled", false);
      expect(field()).toHaveProperty("value", "Neither");
    });

    it("leaves words as a new message where the session’s box was begun in answer to something and emptied", async () => {
      const hub = await opened([ONE]);
      const { draftAt, leaveWords, useTells } = await import("./tell");
      const box = () => draftAt(useTells.getState().drafts, "mac/one");
      const begun = (text: string) => act(() => useTells.setState(({ drafts }) => ({ drafts: { ...drafts, "mac/one": { text, answers: "mac/question:t@1" } } })));
      begun("");
      act(() => void leaveWords("mac", "one", ["Neither"], "Why."));
      expect(box()).toEqual({ text: "Neither" });
      begun("Mine");
      act(() => void leaveWords("mac", "one", ["Neither"], "Why."));
      expect(box()).toEqual({ text: "Mine\n\nNeither", answers: "mac/question:t@1" });
      expect(hub.people.sam!.lines.one ?? []).toEqual([]);
    });

    it("says that a question was closed before its answer came, whose words stay in the session’s box", async () => {
      const hub = await opened([ONE]);
      const release = held(hub);
      hub.tells.push(REFUSES("question_closed"));
      await send("Neither");
      act(() => hub.change("sam", () => OVER));
      await pass(61_500);
      release();
      await pass(100);
      expect(screen.getByText("That question was closed in its terminal, so your answer wasn’t given. Your words are in the session’s message box, not sent.")).toBeTruthy();
      await toSession();
      expect(field()).toHaveProperty("value", "Neither");
      expect(posts(LINE)).toEqual([]);
    });

    it("can be left unanswered", async () => {
      const hub = await opened([ONE]);
      await answer("Don’t answer");
      expect(native.asked.filter((a) => a.path === "/api/desk/needs/decide").map((a) => a.body)).toEqual([{ at: { kind: "session", sessionId: "one", approvalId: "p" }, choice: "deny" }]);
      expect(hub.people.sam!.needs).toEqual([]);
    });

    it("keeps its answers in place until the one given is settled", async () => {
      const hub = await opened([ONE]);
      let release = (): void => undefined;
      hub.holds.set(`POST ${DIALOG}`, new Promise((resolve) => (release = resolve)));
      await answer("B");
      expect(hub.people.sam!.sessions[0]!.pending).toBeNull();
      expect(page().getByRole("button", { name: /^A/ })).toHaveProperty("disabled", true);
      release();
      await pass(100);
      expect(document.querySelector(".over")).toBeNull();
    });

    it("is answered from the session where the computer can’t", async () => {
      await opened([]);
      expect(page().getByText("It asks this in its terminal.")).toBeTruthy();
      expect(page().getByText("Stop it, then answer in your own words.")).toBeTruthy();
      expect(page().getByRole("button", { name: "Go to the session" })).toBeTruthy();
    });

    it("is said to be answered where it was, meanwhile", async () => {
      const hub = await opened([ONE]);
      hub.tells.push({ status: 409, body: { error: "Already answered." } });
      await answer(/^A/);
      expect(screen.getByText("That was already answered.")).toBeTruthy();
    });
  });

  describe("what it asked", () => {
    const [first, second] = [asks("question:t1"), asks("question:t2", { ask: "Delete it all?", options: ["Yes", "No"] })];
    const asksNow = async (hub: SharedHub): Promise<void> => {
      act(() => hub.change("sam", () => ({ needs: [second] })));
      await pass(50);
    };
    const REFUSED = "Yes|Not sent: It isn’t asking that any more.|Change it|Don’t send";

    it("gets no answer after a newer question took its place, the app restarted", async () => {
      const hub = await inSession({ state: "asking" }, { needs: [first] });
      act(() => native.set("mac", { link: "asleep" }));
      await pass(20);
      await send("Yes");
      hub.people.sam!.needs = [second];
      await again();
      act(() => native.set("mac", { link: "online" }));
      await pass(100);
      fireEvent.click(await screen.findByText("one"));
      await pass(50);
      expect(posts(LINE)).toEqual([]);
      expect(told()).toEqual([REFUSED]);
    });

    it("gets none by Try again, nor from behind another", async () => {
      const hub = await inSession({ state: "asking" }, { needs: [first] });
      hub.tells.push({ status: 409, body: { error: "Not now." } });
      await send("Yes");
      await asksNow(hub);
      await does("Try again");
      expect(posts(LINE)).toHaveLength(1);
      expect(told()).toEqual([REFUSED]);
    });

    it("isn’t what words begun for it go to later", async () => {
      const hub = await inSession({ state: "asking" }, { needs: [first] });
      fireEvent.change(field(), { target: { value: "Yes" } });
      await asksNow(hub);
      expect(page().getByRole("alert").textContent).toBe("It asked something new since you began writing.");
      expect(field()).toHaveProperty("value", "Yes");
      await does("Send");
      await does("Keep my words");
      expect(posts(LINE)).toEqual([]);
      expect(page().getByRole("alert")).toBeTruthy();
      await answer("Keep my words");
      expect(page().queryByRole("alert")).toBeNull();
      await does("Send");
      expect(posts(LINE)).toEqual([{ text: "Yes", when: "queue" }]);
    });

    it("keeps the box the person is writing in as it first asks", async () => {
      const hub = await inSession();
      const box = field();
      fireEvent.change(box, { target: { value: "Yes" } });
      act(() => hub.change("sam", ({ sessions }) => ({ sessions: sessions.map((s) => ({ ...s, state: "asking" as const })), needs: [first] })));
      await pass(50);
      expect(field()).toBe(box);
      expect(page().getByRole("alert").textContent).toBe("It asked something since you began writing.");
    });

    it.each([
      ["whole seconds", "2026-12-26T09:00:00Z"],
      ["microseconds", "2026-12-26T09:00:00.123456Z"],
    ])("is the same however far its computer’s clock is, and however that said when (%s)", async (_, since) => {
      const hub = await inSession({ state: "asking" }, { needs: [{ ...first, since }] });
      fireEvent.change(field(), { target: { value: "Ye" } });
      hub.ahead = -45_678;
      act(() => hub.change("sam", () => ({})));
      await pass(50);
      expect(page().queryByRole("alert")).toBeNull();
      await send("Yes");
      expect(rows(hub)).toEqual(["Yes"]);
    });

    it("is dismissed by a computer of another clock", async () => {
      const hub = hubOf({ sessions: [session("one", { state: "asking" })], needs: [{ ...first, since: new Date(Date.now() - 60_000).toISOString() }] });
      hub.ahead = 98_765;
      await open();
      await toNeed();
      await answer("Dismiss");
      expect(posts("/api/desk/sessions/one/asked/dismiss")).toHaveLength(1);
    });

    it("is read again where that took long, before an answer goes", async () => {
      const hub = await inSession({ state: "asking" }, { needs: [first] });
      let release = (): void => undefined;
      hub.holds.set("GET /api/desk/floor", new Promise((resolve) => (release = resolve)));
      await send("Yes");
      hub.people.sam!.needs = [second];
      await pass(3_000);
      hub.holds.clear();
      release();
      await pass(100);
      expect(posts(LINE)).toEqual([]);
      expect(told()).toEqual([REFUSED]);
    });

    it("isn’t dismissed in place of a newer one", async () => {
      const hub = hubOf({ sessions: [session("one", { state: "asking" })], needs: [first] });
      await open();
      await toNeed();
      hub.people.sam!.needs = [second];
      await answer("Dismiss");
      expect(posts("/api/desk/sessions/one/asked/dismiss")).toEqual([]);
      expect(screen.getByText("That was already answered.")).toBeTruthy();
    });

    it("stays answered as the app opens again, unless the answer never went in", async () => {
      const hub = await inSession({ state: "asking" }, { needs: [second] });
      await answer("Yes");
      hub.people.sam!.needs = [second];
      await pass(1_100);
      await again();
      fireEvent.click(await screen.findByText("one"));
      await pass(50);
      expect(page().queryByRole("button", { name: "No" })).toBeNull();
      act(() => void hub.tellLine("sam", "one", { ...hub.people.sam!.lines.one![0]!, delivery: "refused" }));
      await pass(50);
      expect(page().getByRole("button", { name: "No" })).toBeTruthy();
    });
  });

  it("offers no answer that would start a session where the phone may not", async () => {
    await inSession({ state: "asking" }, { needs: [asks("question:t", { options: ["Red"] })] }, { mayRun: false });
    expect(page().queryByRole("button", { name: "Red" })).toBeNull();
    expect(page().queryByRole("textbox")).toBeNull();
  });
});

describe("writing to an agent", () => {
  it("keeps what is being written while the app is closed", async () => {
    const { sam } = await import("../dev/data");
    hubOf(sam());
    const toChat = async () => {
      fireEvent.click(within(await screen.findByRole("navigation")).getByRole("button", { name: /Chat/ }));
      await pass(50);
      return screen.getByRole("textbox", { name: "Message Desk" });
    };
    await open();
    fireEvent.change(await toChat(), { target: { value: "Half a thought" } });
    await pass(1_100);
    await again();
    expect(await toChat()).toHaveProperty("value", "Half a thought");
  });
});
