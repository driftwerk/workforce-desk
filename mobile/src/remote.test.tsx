import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computer, nobody, workspace } from "../dev/data";
import { SharedHub } from "../dev/hub";
import { StubNative } from "../dev/native";
import { RemoteHub } from "../dev/remote";
import type { Outgoing } from "./outbox";

let native: StubNative;
let close: (() => void) | undefined;

const ID = "3f0c1e2a-0000-4000-8000-00000000000";

/** A workspace `id` this phone is connected to. */
const joins = (id: string, over: Parameters<typeof workspace>[1] = {}, agents?: RemoteHub["agents"]): RemoteHub => {
  const hub = new RemoteHub(id, agents, () => native.cut(id));
  native.hubs.set(id, hub.as());
  native.workspaces = { ...native.workspaces, hubs: [...native.workspaces.hubs, workspace(id, over)] };
  return hub;
};

const open = async (): Promise<void> => {
  vi.resetModules();
  const [{ App }, { listenToComputers }, { followDesks }, { restoreTheme }, { listenToWorkspaces }] = await Promise.all([
    import("./App"),
    import("./computers"),
    import("./live"),
    import("./theme"),
    import("./workspaces"),
  ]);
  restoreTheme();
  const stop = followDesks();
  close = () => {
    cleanup();
    stop();
    close = undefined;
  };
  await Promise.all([listenToComputers(), listenToWorkspaces()]);
  await act(async () => void render(<App />));
};

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Has a workspace do something, and the phone hear it. */
const has = (done: () => void) =>
  act(async () => {
    done();
    await vi.advanceTimersByTimeAsync(0);
  });
const press = (name: string | RegExp): boolean => fireEvent.click(screen.getByRole("button", { name }));
const tab = (name: RegExp): boolean => fireEvent.click(within(screen.getByRole("navigation")).getByRole("button", { name }));
const talk = (): HTMLElement => screen.getByRole("log");
const write = async (text: string): Promise<void> => {
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: text } });
  await act(async () => void press("Send"));
};
const waiting = (id: string): Outgoing[] => JSON.parse(native.saved.get(`${id}/outbox`) ?? "[]") as Outgoing[];
const sentTo = (hub: RemoteHub) => hub.heard.filter((f) => f.type === "chat");
const ready = () => screen.findByText(/^Say something to/);
/** Long enough connected that a turn which still ran would have said so. */
const settled = async (): Promise<void> => {
  await ready();
  await pass(16_000);
};

/** The app goes out of sight, and is back after `ms`. */
const suspended = async (ms: number, meanwhile: () => void = () => undefined): Promise<void> => {
  const sight = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  meanwhile();
  vi.setSystemTime(Date.now() + ms);
  sight.mockRestore();
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  await pass(0);
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  native = new StubNative().install();
});
afterEach(() => {
  close?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a chat in a workspace", () => {
  it("is where the app opens with no computer, and says what isn’t there", async () => {
    joins("w");
    await open();
    expect(await screen.findByRole("heading", { name: "Scout" })).toBeDefined();
    expect(screen.getByText("Example Works")).toBeDefined();
    expect(await screen.findByText(/When it needs your approval, give it in Desk on your computer/)).toBeDefined();
    tab(/Needs you/);
    expect(screen.queryByText("Nothing needs you")).toBeNull();
    expect(screen.getByRole("button", { name: "Connect my computer" })).toBeDefined();
    tab(/Sessions/);
    expect(screen.getByText("Your sessions show here")).toBeDefined();
  });

  it("sends a message and shows its answer as it’s written, then as it’s kept", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("works");
    await write("Hello there");
    expect(await within(talk()).findByText("Hello there")).toBeDefined();
    await has(() => hub.write("Half an ans"));
    expect(within(talk()).getByText("Half an ans").closest("[aria-live=off]")).not.toBeNull();
    expect(screen.getByText("Scout is thinking")).toBeDefined();
    await has(() => hub.write("wer"));
    await has(() => hub.end());
    await waitFor(() => expect(within(talk()).queryByLabelText("Reply, as it’s written")).toBeNull());
    expect(within(talk()).getAllByText("Half an answer")).toHaveLength(1);
    expect(within(talk()).getAllByText("Hello there")).toHaveLength(1);
    expect(waiting("w")).toEqual([]);
  });

  it("goes over its own connection, to wait its turn, and claims nothing the phone can’t show", async () => {
    const hub = joins("w");
    const opened = vi.spyOn(native.hubs.get("w")!, "socket");
    await open();
    await ready();
    await write("Hello");
    await waitFor(() => expect(sentTo(hub)).toHaveLength(1));
    const [frame] = sentTo(hub);
    expect(frame).toMatchObject({ content: "Hello", channel: "desk", agent_id: "scout", mode: "queue", session_id: "w-scout", desk: { place: { kind: "dm" }, message: hub.saidWith("scout")[0]!.client_id } });
    expect(frame).not.toHaveProperty("answers_approvals");
    const paths = opened.mock.calls.map(([path]) => new URL(path, "https://hub.example.com")).filter((u) => u.pathname === "/ws");
    expect(paths.length).toBeGreaterThan(0);
    paths.forEach((u) => ["card", "channels", "token"].forEach((flag) => expect(u.searchParams.has(flag)).toBe(false)));
    expect(paths[0]!.searchParams.get("rich")).not.toContain("chart_specs");
    expect(native.asked.some((a) => a.path.includes("/desk/dm/"))).toBe(false);
    expect(native.asked.some((a) => /floor|needs-you|appearance/.test(a.path))).toBe(false);
  });

  it("shows an answer that began on the person’s computer", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.keep("scout", { from: "user", text: "Asked at my desk", client_id: `${ID}1` });
    await has(() => hub.begin("scout", "from-the-mac"));
    await has(() => hub.write("Answering your desk"));
    expect(await within(talk()).findByText("Asked at my desk")).toBeDefined();
    expect(within(talk()).getByText("Answering your desk")).toBeDefined();
    expect(screen.getByRole("button", { name: "Stop Scout" })).toBeDefined();
  });

  it("shows what came without being asked for", async () => {
    const hub = joins("w");
    await open();
    await ready();
    await has(() => hub.deliver("scout", "Your reminder"));
    expect(await within(talk()).findByText("Your reminder")).toBeDefined();
  });

  it("can only be read where the workspace can’t say which messages it has", async () => {
    const hub = joins("w");
    hub.features = ["desk.place", "desk.stream", "desk.queue"];
    await open();
    expect(await screen.findByText(/You can only read here/)).toBeDefined();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("can only be read with an agent that takes no messages from a phone", async () => {
    joins("w", {}, [{ id: "scout", name: "Scout", default: true, takesPhoneMessages: false }]);
    await open();
    expect(await screen.findByText(/Talk to it in Desk on your computer/)).toBeDefined();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("says where an approval is given, and that a card’s buttons are there too", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("works");
    await write("Send it");
    await has(() => hub.say("scout", { type: "permission_prompt", request_id: "r1", content: "send an email", turn_ref: hub.turn!.ref }));
    expect(screen.getByText("Scout asked for an approval. Answer it in Desk on your computer.")).toBeDefined();
    await has(() => {
      hub.write("It’s with whoever approves it.");
      hub.end();
    });
    await waitFor(() => expect(within(talk()).queryByLabelText("Reply, as it’s written")).toBeNull());
    expect(screen.getByText(/asked for an approval/)).toBeDefined();
    hub.keep("scout", { text: "Pick one", desk: { item: { kind: "decision", itemId: "i1" } } as never });
    await has(() => hub.say("scout", { type: "message", content: "Pick one" }));
    expect(await screen.findByText("The buttons for this are in Desk on your computer.")).toBeDefined();
    expect(native.asked.some((a) => /floor|needs-you/.test(a.path))).toBe(false);
  });

  it("still says what waits on the person when they come back to it, until they go on", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("works");
    await write("Send it");
    await has(() => {
      hub.say("scout", { type: "permission_prompt", request_id: "r1", content: "send an email", turn_ref: hub.turn!.ref });
      hub.write("Someone has to approve it.");
      hub.end();
    });
    tab(/Sessions/);
    tab(/Chat/);
    expect(await screen.findByText(/asked for an approval/)).toBeDefined();
    await write("Thanks");
    await waitFor(() => expect(screen.queryByText(/asked for an approval/)).toBeNull());
  });

  it("no longer says it once they went on in Desk meanwhile", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("works");
    await write("Send it");
    await has(() => {
      hub.say("scout", { type: "permission_prompt", request_id: "r1", content: "send an email", turn_ref: hub.turn!.ref });
      hub.write("Someone has to approve it.");
      hub.end();
    });
    await screen.findByText(/asked for an approval/);
    tab(/Sessions/);
    hub.keep("scout", { from: "user", text: "Never mind", client_id: "3f0c1e2a-0000-4000-8000-0000000000aa" });
    hub.keep("scout", { text: "All right" });
    tab(/Chat/);
    expect(await within(talk()).findByText("All right")).toBeDefined();
    expect(screen.queryByText(/asked for an approval/)).toBeNull();
  });

  it("begins anew at the person’s word, and goes on there", async () => {
    const hub = joins("w");
    hub.keep("scout", { text: "From before" });
    await open();
    await screen.findByText("From before");
    hub.does.push({ command: "New session started" });
    await write("/new");
    expect(await within(talk()).findByText("New session started")).toBeDefined();
    await waitFor(() => expect(screen.queryByText("From before")).toBeNull());
    await write("Hello again");
    expect(await within(talk()).findByText("w heard: Hello again")).toBeDefined();
    expect(sentTo(hub).at(-1)).toMatchObject({ session_id: "w-scout-1" });
  });

  it("shows what the workspace answers itself, though it keeps none of it", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push({ command: "All is well" });
    await write("/status");
    expect(await within(talk()).findByText("All is well")).toBeDefined();
    await pass(20_000);
    expect(within(talk()).getByText("/status")).toBeDefined();
    expect(within(talk()).getByText("All is well")).toBeDefined();
    expect(waiting("w")).toEqual([]);
    expect(sentTo(hub)).toHaveLength(1);
  });
});

describe("an older workspace", () => {
  it.each(["page", "notFound"] as const)("that keeps no conversations is said to be too old: %s", async (answer) => {
    const hub = joins("w");
    hub.hasConversations = answer;
    await open();
    expect(await screen.findByText("This workspace is too old to show its chats here.")).toBeDefined();
    expect(screen.queryByText("Getting the conversation…")).toBeNull();
    await write("Hello");
    await pass(30_000);
    expect(waiting("w")).toMatchObject([{ state: "waiting", tried: false, why: "This workspace is too old to show its chats here." }]);
    expect(screen.getByRole("button", { name: "Don’t send" })).toBeDefined();
    expect(sentTo(hub)).toEqual([]);
    const reads = (): number => native.asked.filter((a) => a.path.includes("/conversations/")).length;
    const before = reads();
    await pass(120_000);
    expect(reads() - before).toBeLessThan(6);
  });

  it.each(["page", "notFound"] as const)("that only seemed so while it was brought up to date is sent what waits: %s", async (answer) => {
    const hub = joins("w");
    hub.hasConversations = answer;
    await open();
    await screen.findByText(/too old/);
    await write("Hello");
    hub.hasConversations = true;
    await pass(65_000);
    expect(hub.askedOf("scout")).toEqual(["Hello"]);
    expect(screen.queryByText(/too old/)).toBeNull();
  });

  it.each(["page", "notFound"] as const)("isn’t said to have lost an agent, or to be old, while who is there can’t be read: %s", async (answer) => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("lostBefore");
    const real = native.hubs.get("w")!;
    await write("Hello");
    native.hubs.set("w", { ...real, fetch: (...asked) => (asked[1] === "/api/agents" ? { status: 502 } : real.fetch(...asked)) });
    hub.hasConversations = answer;
    await pass(20_000);
    expect(waiting("w")).toMatchObject([{ state: "waiting", tried: true }]);
    expect(screen.queryByText(/too old|isn’t there any more/)).toBeNull();
    native.hubs.set("w", real);
    hub.hasConversations = true;
    await pass(10_000);
    expect(hub.askedOf("scout")).toEqual(["Hello"]);
  });

  it("that has no link is asked for one ever so rarely, and talked to all the same", async () => {
    const hub = joins("w");
    hub.hasLink = false;
    const links = vi.spyOn(native.hubs.get("w")!, "lacks");
    await open();
    await ready();
    await pass(120_000);
    expect(links.mock.calls.filter(([path]) => path === "/ws/desk")).toHaveLength(1);
    await write("Hello");
    expect(await within(talk()).findByText("w heard: Hello")).toBeDefined();
    hub.hasLink = true;
    await pass(600_000);
    expect(links.mock.calls.filter(([path]) => path === "/ws/desk")).toHaveLength(2);
    await has(() => hub.deliver("scout", "By the link"));
    expect(await within(talk()).findByText("By the link")).toBeDefined();
  });
});

describe("an older workspace that is back", () => {
  it("has what was said meanwhile read, though its chat isn’t open", async () => {
    const hub = joins("w");
    hub.hasLink = false;
    await open();
    await ready();
    tab(/Sessions/);
    await has(() => native.setWorkspace("w", { state: "unreachable" }));
    hub.keep("scout", { text: "While you were away" });
    await has(() => native.setWorkspace("w", { state: "connected" }));
    await pass(1_000);
    const { useChats } = await import("./chat");
    expect(useChats.getState().chats["w/scout"]?.read?.messages.map((m) => m.content)).toEqual(["While you were away"]);
  });
});

describe("what is being written", () => {
  it("is shown a few times a second, and draws the rest of the conversation once", async () => {
    let drawn = 0;
    vi.doMock("./Log", async (real) => {
      const log = await real<typeof import("./Log")>();
      const Log: typeof log.Log = (props) => (drawn++, log.Log(props));
      return { ...log, Log };
    });
    const hub = joins("w");
    await open();
    vi.doUnmock("./Log");
    await ready();
    hub.does.push("works");
    await write("A story");
    await has(() => hub.write("Once"));
    await pass(1_000);
    const { useLines } = await import("./lines");
    vi.setTimerTickMode("manual");
    let changes = 0;
    const stop = useLines.subscribe(() => void changes++);
    const before = drawn;
    for (let i = 0; i < 100; i++) {
      hub.write(` ${i}`);
      await pass(5);
    }
    await pass(100);
    stop();
    expect(within(talk()).getByLabelText("Reply, as it’s written").textContent).toMatch(/^Once 0 1 .* 99$/);
    expect(changes).toBeLessThan(20);
    expect(drawn - before).toBeLessThan(3);
  });

  it("isn’t lost when its connection is", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("works");
    await write("A story");
    vi.setTimerTickMode("manual");
    await has(() => {
      hub.write("Once upon");
      hub.write(" a time");
      native.cut("w");
    });
    await pass(100);
    expect(within(talk()).getByText("Once upon a time")).toBeDefined();
    expect(within(talk()).getByText(/can’t tell whether Scout is still working/)).toBeDefined();
  });
});

describe("a turn that says nothing for long", () => {
  const UNSURE = /can’t tell whether Scout is still working/;
  const stops = () => screen.queryByRole("button", { name: "Stop Scout" });

  /** Has one run, and what the workspace says first on later connections
   *  come only as `held` is called, but for what `isHeld` lets by. */
  const running = async (hub: RemoteHub, isHeld: (type: string) => boolean): Promise<{ held: (() => void)[] }> => {
    const held: (() => void)[] = [];
    await open();
    await settled();
    hub.does.push("works");
    await write("Take your time");
    await has(() => hub.write("Half of it, "));
    const real = native.hubs.get("w")!;
    native.hubs.set("w", { ...real, socket: (path, say) => real.socket(path, (frame) => (isHeld((frame as { type: string }).type) ? void held.push(() => say(frame)) : say(frame))) });
    return { held };
  };
  /** To the moment its connection is made anew. */
  const untilRenewed = () => pass(120_500);

  it("is back, with its words, when the workspace says late that it runs", async () => {
    const hub = joins("w");
    const { held } = await running(hub, (type) => type === "turn_snapshot");
    await untilRenewed();
    await pass(25_000);
    expect(stops()).toBeNull();
    await has(() => held.at(-1)!());
    expect(stops()).not.toBeNull();
    expect(within(talk()).getByText("Half of it,")).toBeDefined();
    await has(() => {
      hub.write("and the rest");
      hub.end();
    });
    await pass(1_000);
    expect(within(talk()).getAllByText("Half of it, and the rest")).toHaveLength(1);
    expect(stops()).toBeNull();
  });

  it("shows its answer at its end, though the workspace never said that it ran", async () => {
    const hub = joins("w");
    await running(hub, (type) => type === "turn_snapshot");
    await untilRenewed();
    await pass(25_000);
    await has(() => {
      hub.write("and the rest");
      hub.end();
    });
    await pass(1_000);
    expect(within(talk()).getByText("Half of it, and the rest")).toBeDefined();
    expect(sentTo(hub)).toHaveLength(1);
  });

  it("stays stopped once the person stopped it, though the workspace says that it runs", async () => {
    const hub = joins("w");
    await running(hub, () => false);
    hub.stops = false;
    press("Stop Scout");
    await act(async () => void press("Stop"));
    await has(() => hub.say("scout", { type: "turn_snapshot", text: "Half of it, ", turn_ref: hub.turn!.ref }));
    expect(stops()).toBeNull();
  });

  it("is shown at work while this phone asks whether it is, for a few seconds", async () => {
    const hub = joins("w");
    const { held } = await running(hub, () => true);
    await untilRenewed();
    await pass(2_000);
    expect(held.length).toBeGreaterThan(0);
    expect(stops()).not.toBeNull();
    expect(screen.queryAllByText(UNSURE)).toEqual([]);
    await pass(4_000);
    expect(stops()).toBeNull();
    expect(screen.getAllByText(UNSURE).length).toBeGreaterThan(0);
  });

  it("can’t be told to run once its connection is lost, also while this phone asks", async () => {
    const hub = joins("w");
    await running(hub, () => true);
    await untilRenewed();
    await has(() => native.cut("w"));
    expect(stops()).toBeNull();
    expect(screen.getAllByText(UNSURE).length).toBeGreaterThan(0);
  });

  it.each([true, false])("is stopped as soon as it’s connected again, or it’s said that it couldn’t be: %s", async (connects) => {
    const hub = joins("w");
    const { held } = await running(hub, () => true);
    await untilRenewed();
    press("Stop Scout");
    await act(async () => void press("Stop"));
    const cancels = () => hub.heard.filter((f) => f.type === "cancel");
    expect(cancels()).toEqual([]);
    if (connects) {
      await has(() => held.splice(0).forEach((says) => says()));
      expect(cancels()).toHaveLength(1);
      expect(stops()).toBeNull();
      return;
    }
    await pass(5_000);
    expect(cancels()).toEqual([]);
    expect(screen.getByText("This phone isn’t connected to it just now. Try again in a moment.")).toBeDefined();
  });
});

describe("a message to a workspace", () => {
  it("goes again, once, when the connection went before it was kept", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("lostBefore");
    await write("Only once");
    await waitFor(() => expect(sentTo(hub)).toHaveLength(1));
    expect(hub.askedOf("scout")).toEqual([]);
    expect(waiting("w")).toMatchObject([{ text: "Only once", tried: true }]);
    await pass(8_000);
    expect(hub.askedOf("scout")).toEqual(["Only once"]);
    expect(sentTo(hub).map((f) => (f.desk as { message: string }).message)).toEqual(Array(2).fill(hub.saidWith("scout")[0]!.client_id));
    await pass(30_000);
    expect(sentTo(hub)).toHaveLength(2);
  });

  it("doesn’t go again when it was kept as the connection went", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("lostAfter");
    await write("Kept");
    await pass(30_000);
    expect(sentTo(hub)).toHaveLength(1);
    expect(waiting("w")).toEqual([]);
    expect(within(talk()).getAllByText("Kept")).toHaveLength(1);
  });

  it("doesn’t go again while the conversation can’t be read", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("lostAfter");
    await write("Kept");
    hub.fails = { status: 500, body: { error: "It broke." } };
    await pass(60_000);
    expect(sentTo(hub)).toHaveLength(1);
    expect(waiting("w")).toHaveLength(1);
    hub.fails = null;
    await pass(30_000);
    expect(sentTo(hub)).toHaveLength(1);
    expect(waiting("w")).toEqual([]);
  });

  it("is found however much was said since", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("lostAfter");
    await write("Long ago");
    for (let i = 0; i < 120; i++) hub.keep("scout", { text: `Later ${i}` });
    await pass(30_000);
    expect(sentTo(hub)).toHaveLength(1);
    expect(waiting("w")).toEqual([]);
  });

  it("that nothing is said of is looked for, on a new connection", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("silent");
    await write("Anyone?");
    await pass(50_000);
    expect(sentTo(hub)).toHaveLength(1);
    await pass(20_000);
    expect(hub.askedOf("scout")).toEqual(["Anyone?"]);
    expect(sentTo(hub)).toHaveLength(2);
  });

  it("waits while the agent is busy, can be taken back, and goes once it’s free", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("busy");
    await write("When you can");
    expect(await screen.findByText(/it’s still busy/)).toBeDefined();
    expect(screen.getByRole("button", { name: "Don’t send" })).toBeDefined();
    await pass(16_000);
    expect(hub.askedOf("scout")).toEqual(["When you can"]);
  });

  it("goes as soon as the turn before it is over", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("works");
    await write("First");
    await within(talk()).findByText("First");
    await write("Second");
    await pass(100);
    expect(sentTo(hub)).toHaveLength(1);
    await has(() => {
      hub.write("Done");
      hub.end();
    });
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["First", "Second"]));
  });

  it("goes when its agent is free, though the person left the chat", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("busy");
    await write("Meanwhile");
    await screen.findByText(/it’s still busy/);
    tab(/Sessions/);
    await pass(16_000);
    expect(hub.askedOf("scout")).toEqual(["Meanwhile"]);
  });

  it("is given back when its agent is gone, and holds no connection", async () => {
    const hub = joins("w", {}, [{ id: "scout", name: "Scout", default: true }, { id: "ledger", name: "Ledger" }]);
    await open();
    await ready();
    hub.does.push("busy");
    await write("Are you there");
    await screen.findByText(/it’s still busy/);
    hub.agents = [{ id: "ledger", name: "Ledger", default: true }];
    hub.dms.scout = [];
    await pass(40_000);
    expect(waiting("w")).toMatchObject([{ state: "refused" }]);
    expect(screen.getByText(/^Not sent: It isn’t there any more/)).toBeDefined();
    expect(screen.queryByText(/too old/)).toBeNull();
    const reads = () => native.asked.filter((a) => a.path.includes("/conversations/scout")).length;
    const before = reads();
    await pass(60_000);
    expect(reads()).toBe(before);
    expect(hub.connectedTo("scout")).toBe(0);
    hub.agents = [...hub.agents, { id: "scout", name: "Scout" }];
    await pass(200_000);
    expect(sentTo(hub)).toHaveLength(1);
    expect(screen.getByText("Not sent: It couldn’t be sent at the time.")).toBeDefined();
    press("Try again");
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["Are you there"]));
    await write("And now");
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["Are you there", "And now"]));
  });

  it("given back stays so once its agent is back, also after the app was closed", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("busy");
    await write("Are you there");
    await screen.findByText(/it’s still busy/);
    tab(/Sessions/);
    const { agents } = hub;
    hub.agents = [];
    await pass(70_000);
    expect(waiting("w")).toMatchObject([{ state: "refused" }]);
    hub.agents = agents;
    await pass(130_000);
    close!();
    await open();
    await pass(130_000);
    expect(sentTo(hub)).toHaveLength(1);
    expect(waiting("w")).toMatchObject([{ state: "refused" }]);
    press("Try again");
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["Are you there"]));
  });

  const GONE = "It isn’t there any more, or can’t take messages from a phone.";
  const leaves = (over: Partial<Outgoing>) => native.saved.set("w/outbox", JSON.stringify([{ id: `${ID}7`, agent: "scout", text: "From before", at: new Date().toISOString(), state: "waiting", tried: false, ...over }]));
  const DAY = 86_400_000;
  const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

  it("isn’t said to follow anything before it is first sent, by which it is looked for", async () => {
    const hub = joins("w");
    hub.keep("scout", { text: "Hello" });
    leaves({ state: "unsure", tried: true });
    await open();
    await screen.findByText("Hello");
    await write("Behind it");
    await has(() => hub.deliver("scout", "Your reminder"));
    await screen.findByText("Your reminder");
    await pass(1_000);
    expect(waiting("w").map((m) => [m.text, "after" in m])).toEqual([["From before", false], ["Behind it", false]]);
  });

  it("that may have been sent before its agent was gone is found, however much was said since, and frees the one behind it", async () => {
    const hub = joins("w");
    hub.keep("scout", { from: "user", text: "From before", client_id: `${ID}7` });
    for (let i = 0; i < 120; i++) hub.keep("scout", { text: `Later ${i}` });
    leaves({ at: ago(7 * DAY), state: "unsure", tried: true, why: GONE });
    native.saved.set("w/outbox", JSON.stringify([...waiting("w"), { id: `${ID}8`, agent: "scout", text: "Behind it", at: ago(60_000), state: "waiting", tried: false }]));
    const real = native.hubs.get("w")!;
    let goOn = (): void => undefined;
    native.hubs.set("w", {
      ...real,
      fetch: (...asked) => (asked[1].includes("before=") ? new Promise((resolve) => (goOn = () => resolve(real.fetch(...asked)))) : real.fetch(...asked)),
    });
    await open();
    await pass(20_000);
    expect(sentTo(hub)).toEqual([]);
    for (let i = 0; i < 2; i++) await has(() => goOn());
    await pass(100);
    expect(waiting("w")).toEqual([]);
    expect(hub.askedOf("scout")).toEqual(["From before", "Behind it"]);
    expect(sentTo(hub)).toHaveLength(1);
  });

  it("that may have been sent before its agent was gone, and isn’t there, is only said not to be sent", async () => {
    const hub = joins("w");
    leaves({ at: ago(3_600_000), triedAt: ago(3_600_000), state: "unsure", tried: true, why: GONE });
    await open();
    expect(await screen.findByText("Not sent: It couldn’t be sent at the time.")).toBeDefined();
    await pass(130_000);
    expect(sentTo(hub)).toEqual([]);
    press("Try again");
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["From before"]));
  });

  it("that may have been sent before its agent was gone is found once that is back, wherever the person is", async () => {
    const hub = joins("w");
    const { agents } = hub;
    hub.agents = [];
    leaves({ at: ago(3_600_000), triedAt: ago(3_600_000), state: "unsure", tried: true, why: GONE });
    await open();
    await screen.findByRole("navigation");
    tab(/Sessions/);
    await pass(70_000);
    expect(waiting("w")).toMatchObject([{ state: "unsure" }]);
    hub.agents = agents;
    hub.keep("scout", { from: "user", text: "From before", client_id: `${ID}7` });
    await pass(70_000);
    expect(waiting("w")).toEqual([]);
    expect(sentTo(hub)).toEqual([]);
  });

  it("found among the last ones frees what waits behind it, wherever the person is", async () => {
    const hub = joins("w");
    const { agents } = hub;
    hub.agents = [];
    const lost = { id: `${ID}7`, agent: "scout", text: "From before", at: ago(3_600_000), triedAt: ago(3_600_000), state: "unsure", tried: true, why: GONE };
    native.saved.set("w/outbox", JSON.stringify([lost, { id: `${ID}8`, agent: "scout", text: "Behind it", at: ago(60_000), state: "waiting", tried: false }]));
    await open();
    await screen.findByRole("navigation");
    tab(/Sessions/);
    await pass(70_000);
    hub.agents = agents;
    hub.keep("scout", { from: "user", text: "From before", client_id: `${ID}7` });
    await pass(130_000);
    expect(hub.askedOf("scout")).toEqual(["From before", "Behind it"]);
  });

  it("that may have been sent frees what waits behind it, by whichever read shows it", async () => {
    const hub = joins("w");
    const lost = { id: `${ID}7`, agent: "scout", text: "From before", at: ago(3_600_000), triedAt: ago(3_600_000), state: "unsure", tried: true };
    native.saved.set("w/outbox", JSON.stringify([lost, { id: `${ID}8`, agent: "scout", text: "Behind it", at: ago(60_000), state: "waiting", tried: false }]));
    await open();
    await pass(20_000);
    expect(screen.getByText("Waiting for the one above")).toBeDefined();
    hub.keep("scout", { from: "user", text: "From before", client_id: `${ID}7` });
    await has(() => hub.deliver("scout", "News"));
    await pass(1_000);
    expect(hub.askedOf("scout")).toEqual(["From before", "Behind it"]);
  });

  it("the person has sent again while it was looked for stays on its way", async () => {
    const hub = joins("w");
    leaves({ at: ago(3_600_000), triedAt: ago(3_600_000), state: "unsure", tried: true, why: GONE });
    let reads = 0;
    let found = (): void => undefined;
    const real = native.hubs.get("w")!;
    native.hubs.set("w", {
      ...real,
      fetch: (...asked) => {
        const reply = real.fetch(...asked);
        if (!asked[1].includes("/conversations/") || ++reads !== 2) return reply;
        return new Promise((resolve) => (found = () => resolve(reply)));
      },
    });
    await open();
    await screen.findByText(/^May already have been sent/);
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    await pass(1_000);
    hub.does.push("busy");
    await act(async () => void press("Send again"));
    await waitFor(() => expect(waiting("w")).toMatchObject([{ state: "held" }]));
    await has(() => found());
    expect(waiting("w")).toMatchObject([{ state: "held" }]);
    await pass(20_000);
    expect(hub.askedOf("scout")).toEqual(["From before"]);
  });

  it("that may have been a command stays one that may have been sent", async () => {
    const hub = joins("w");
    leaves({ text: "/reset", state: "unsure", tried: true, triedAt: ago(3_600_000), why: GONE });
    await open();
    expect(await screen.findByText("May already have been sent")).toBeDefined();
    await pass(130_000);
    expect(sentTo(hub)).toEqual([]);
  });

  it.each([
    ["never left the phone", false],
    ["was lost on its way", true],
  ])("that %s is given back after a day, and goes at the person’s word", async (_what, tried) => {
    const hub = joins("w");
    leaves({ at: ago(DAY + 1_000), tried, ...(tried ? { triedAt: ago(DAY) } : {}) });
    await open();
    expect(await screen.findByText("Not sent: It waited for more than a day.")).toBeDefined();
    await pass(130_000);
    expect(sentTo(hub)).toEqual([]);
    press("Try again");
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["From before"]));
  });

  it("given back with others goes alone when it’s the one to try again", async () => {
    const hub = joins("w");
    const old = { agent: "scout", at: ago(2 * DAY), state: "waiting", tried: false };
    native.saved.set("w/outbox", JSON.stringify([{ ...old, id: `${ID}7`, text: "First" }, { ...old, id: `${ID}8`, text: "Second" }]));
    await open();
    await waitFor(() => expect(screen.getAllByText("Not sent: It waited for more than a day.")).toHaveLength(2));
    await pass(16_000);
    await act(async () => void fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[1]!));
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["Second"]));
    await pass(30_000);
    expect(waiting("w")).toMatchObject([{ text: "First", state: "refused" }]);
    press("Try again");
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["Second", "First"]));
  });

  it("tried again twice at once goes before another given back all the same", async () => {
    const hub = joins("w");
    const old = { agent: "scout", at: ago(2 * DAY), state: "waiting", tried: false };
    native.saved.set("w/outbox", JSON.stringify([{ ...old, id: `${ID}7`, text: "First" }, { ...old, id: `${ID}8`, text: "Second" }]));
    await open();
    await pass(16_000);
    const again = screen.getAllByRole("button", { name: "Try again" })[1]!;
    await act(async () => {
      fireEvent.click(again);
      fireEvent.click(again);
    });
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["Second"]));
  });

  it("given back as the app opened stays so, though the clock is put right", async () => {
    const hub = joins("w");
    leaves({ at: ago(3_600_000) });
    const now = Date.now();
    vi.setSystemTime(now + 3 * DAY);
    native.unreached.add("w");
    native.workspaces = { ...native.workspaces, hubs: native.workspaces.hubs.map((w) => ({ ...w, state: "unreachable" })) };
    await open();
    await waitFor(() => expect(waiting("w")).toMatchObject([{ state: "refused" }]));
    close!();
    vi.setSystemTime(now);
    native.unreached.delete("w");
    native.workspaces = { ...native.workspaces, hubs: native.workspaces.hubs.map((w) => ({ ...w, state: "connected" })) };
    await open();
    await pass(30_000);
    expect(sentTo(hub)).toEqual([]);
  });

  it("that may have been sent is said to be so after a day out of reach, and looked for once the workspace is back", async () => {
    const hub = joins("w");
    await open();
    await settled();
    hub.does.push("lostAfter");
    await write("On its way");
    native.unreached.add("w");
    await has(() => native.setWorkspace("w", { state: "unreachable" }));
    expect(screen.getByText("Waiting to send")).toBeDefined();
    vi.setSystemTime(Date.now() + DAY);
    await pass(60_000);
    expect(screen.getByText(/^May already have been sent/)).toBeDefined();
    for (let i = 0; i < 60; i++) hub.keep("scout", { text: `Later ${i}` });
    native.unreached.delete("w");
    await has(() => native.setWorkspace("w", { state: "connected" }));
    await pass(5_000);
    expect(waiting("w")).toEqual([]);
    expect(sentTo(hub)).toHaveLength(1);
  });

  it("holds up nothing new while those given up are looked for, in one pass that goes on where it failed", async () => {
    const hub = joins("w");
    for (let i = 0; i < 220; i++) hub.keep("scout", { text: `Before ${i}` });
    const lost = { agent: "scout", at: ago(3_600_000), triedAt: ago(3_600_000), state: "unsure", tried: true, why: GONE };
    native.saved.set("w/outbox", JSON.stringify([{ ...lost, id: `${ID}7`, text: "One" }, { ...lost, id: `${ID}8`, text: "Two" }]));
    const real = native.hubs.get("w")!;
    const earlier: string[] = [];
    let goOn = (): void => undefined;
    native.hubs.set("w", {
      ...real,
      fetch: (...asked) => {
        const before = new URL(asked[1], "https://hub.example.com").searchParams.get("before");
        if (!before) return real.fetch(...asked);
        earlier.push(before);
        if (earlier.length === 2) return { status: 500, body: { error: "It broke." } };
        if (earlier.length > 1) return real.fetch(...asked);
        return new Promise((resolve) => (goOn = () => resolve(real.fetch(...asked))));
      },
    });
    await open();
    await waitFor(() => expect(earlier).toHaveLength(1));
    await has(() => {
      hub.keep("scout", { text: "News" });
      hub.say("scout", { type: "turn_end", turn_ref: "from-the-mac" });
    });
    expect(await within(talk()).findByText("News")).toBeDefined();
    await has(() => goOn());
    await pass(130_000);
    expect(waiting("w").map((m) => m.state)).toEqual(["refused", "refused"]);
    expect(earlier).toHaveLength(5);
    expect(new Set(earlier).size).toBe(4);
  });

  it("that waited for nearly a day still goes by itself", async () => {
    const hub = joins("w");
    leaves({ at: ago(DAY - 60_000) });
    await open();
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["From before"]));
  });

  it("lost on its way over a day ago is found if it’s there", async () => {
    const hub = joins("w");
    hub.keep("scout", { from: "user", text: "From before", client_id: `${ID}7` });
    leaves({ at: ago(2 * DAY), tried: true, triedAt: ago(2 * DAY) });
    await open();
    await pass(10_000);
    expect(waiting("w")).toEqual([]);
    expect(sentTo(hub)).toEqual([]);
  });

  it("is given back after a day though its workspace can’t be reached, and isn’t sent when it’s back", async () => {
    const hub = joins("w");
    await open();
    await ready();
    native.unreached.add("w");
    await has(() => native.setWorkspace("w", { state: "unreachable" }));
    await write("Later then");
    vi.setSystemTime(Date.now() + DAY);
    await pass(60_000);
    expect(screen.getByText("Not sent: It waited for more than a day.")).toBeDefined();
    native.unreached.delete("w");
    await has(() => native.setWorkspace("w", { state: "connected" }));
    await pass(60_000);
    expect(sentTo(hub)).toEqual([]);
    expect(waiting("w")).toMatchObject([{ state: "refused" }]);
  });

  it("isn’t sent when its day ends while the phone gets ready to send it", async () => {
    const hub = joins("w");
    leaves({});
    let isBroken = true;
    const real = native.hubs.get("w")!;
    native.hubs.set("w", {
      ...real,
      fetch: (...asked) => {
        if (!asked[1].includes("/conversations/")) return real.fetch(...asked);
        if (isBroken) return { status: 500, body: { error: "It broke." } };
        vi.setSystemTime(Date.now() + 2 * DAY);
        return real.fetch(...asked);
      },
    });
    await open();
    await pass(30_000);
    expect(waiting("w")).toMatchObject([{ state: "waiting" }]);
    // The next to read it is the message about to go.
    isBroken = false;
    await pass(20_000);
    expect(sentTo(hub)).toEqual([]);
    expect(waiting("w")).toMatchObject([{ state: "refused" }]);
  });

  it("turned away isn’t tried again at once as its own turn is said to end", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("busy", "busy");
    await write("After you");
    await screen.findByText(/it’s still busy/);
    await has(() => hub.say("scout", { type: "turn_end", turn_ref: sentTo(hub)[0]!.turn_ref }));
    await pass(1_000);
    expect(sentTo(hub)).toHaveLength(1);
  });

  it("that waits isn’t tried each time someone else’s is turned away", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("busy", "busy");
    await write("After you");
    await screen.findByText(/it’s still busy/);
    hub.keep("scout", { from: "user", text: "Said to the boss at my desk", client_id: `dm:${ID}8` });
    await has(() => hub.say("scout", { type: "turn_end", turn_ref: "from-the-mac" }));
    expect(await within(talk()).findByText("Said to the boss at my desk")).toBeDefined();
    await pass(1_000);
    expect(sentTo(hub)).toHaveLength(1);
  });

  it("refused without a reason is the workspace’s refusal", async () => {
    joins("w");
    const real = native.hubs.get("w")!;
    native.hubs.set("w", { ...real, fetch: (...asked) => (asked[1].includes("/conversations/") ? { status: 403 } : real.fetch(...asked)) });
    await open();
    await write("Hello");
    expect(await screen.findByText("Not sent: The workspace couldn’t do that, and didn’t say why.")).toBeDefined();
    expect(screen.queryByText(/^Desk couldn’t/)).toBeNull();
  });

  it.each([
    [403, "refused"],
    [429, "waiting"],
    [408, "waiting"],
    [500, "waiting"],
  ])("whose conversation is refused with a %i before it goes is %s", async (status, state) => {
    const hub = joins("w");
    const real = native.hubs.get("w")!;
    native.hubs.set("w", { ...real, fetch: (...asked) => (asked[1].includes("/conversations/") ? { status, body: { error: "Not now." } } : real.fetch(...asked)) });
    await open();
    await write("Hello");
    await pass(20_000);
    expect(waiting("w")).toMatchObject([{ state }]);
    expect(sentTo(hub)).toEqual([]);
  });

  it("that is refused says why, in the workspace’s words", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push({ refused: "You can’t talk to Scout." });
    await write("Hi");
    expect(await screen.findByText("Not sent: You can’t talk to Scout.")).toBeDefined();
    await pass(30_000);
    expect(sentTo(hub)).toHaveLength(1);
    press("Try again");
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["Hi"]));
  });

  it("isn’t taken for refused by what is said to everyone", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("silent");
    await write("Hi");
    await has(() => {
      hub.sayToAll({ type: "error", content: "not you" });
      hub.sayToAll({ type: "error", content: "not you either", turn_ref: "someone-else" });
      hub.sayToAll({ type: "pong" });
    });
    expect(screen.queryByText(/not you/)).toBeNull();
    expect(screen.getByText("Sending…")).toBeDefined();
    expect(screen.getByRole("button", { name: "Stop Scout" })).toBeDefined();
  });

  it("whose turn ended with nothing kept is the person’s to settle, and never goes by itself", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("vanishes");
    await write("Where did it go");
    expect(await screen.findByText("May already have been sent")).toBeDefined();
    await pass(120_000);
    expect(sentTo(hub)).toHaveLength(1);
    press("Send again");
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["Where did it go"]));
  });

  it("that may be a command is never sent again unasked", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("lostBefore");
    await write("/reset");
    await pass(60_000);
    expect(sentTo(hub)).toHaveLength(1);
    expect(screen.getByText("May already have been sent")).toBeDefined();
    hub.does.push({ command: "Cleared" });
    press("Send again");
    expect(await within(talk()).findByText("Cleared")).toBeDefined();
    expect(sentTo(hub)).toHaveLength(2);
  });

  it("goes once after the app was suspended with it on its way", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("silent");
    await write("On the train");
    await suspended(60_000);
    await pass(1_000);
    expect(hub.askedOf("scout")).toEqual(["On the train"]);
    await pass(60_000);
    expect(sentTo(hub)).toHaveLength(2);
  });

  it("is found, not sent again, by an app that was closed with it on its way", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("silent");
    await write("Before the crash");
    await waitFor(() => expect(waiting("w")).toMatchObject([{ state: "sending", tried: true }]));
    close!();
    hub.keep("scout", { from: "user", text: "Before the crash", client_id: waiting("w")[0]!.id });
    hub.keep("scout", { text: "I got it" });
    await open();
    expect(await within(await screen.findByRole("log")).findByText("I got it")).toBeDefined();
    await pass(30_000);
    expect(sentTo(hub)).toHaveLength(1);
    expect(waiting("w")).toEqual([]);
  });

  it("written while the workspace can’t be reached waits, and goes when it’s back", async () => {
    const hub = joins("w");
    await open();
    await ready();
    native.unreached.add("w");
    await has(() => native.setWorkspace("w", { state: "unreachable" }));
    await write("Later then");
    expect(screen.getByText("What waits here goes when Example Works is back.")).toBeDefined();
    expect(sentTo(hub)).toEqual([]);
    await pass(5_000);
    expect(native.checked).toContain("w");
    native.unreached.delete("w");
    await pass(20_000);
    expect(hub.askedOf("scout")).toEqual(["Later then"]);
    expect(sentTo(hub)).toHaveLength(1);
  });
});

describe("a message a workspace kept and never answered", () => {
  const unanswered = () => screen.findByText(/^Sent, but not answered/);
  const kept = (hub: RemoteHub): void => hub.keep("scout", { from: "user", text: "Still there?", client_id: `${ID}2` });

  it("is said to be so, and goes again only as the person asks, as the same one", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("lostAfter");
    await write("Still there?");
    await pass(8_000);
    expect(screen.queryByText(/not answered/)).toBeNull();
    await pass(60_000);
    expect(await unanswered()).toBeDefined();
    expect(sentTo(hub)).toHaveLength(1);
    await act(async () => void press("Send again"));
    expect(await within(talk()).findByText("w heard: Still there?")).toBeDefined();
    expect(hub.askedOf("scout")).toEqual(["Still there?"]);
    expect(screen.queryByText(/not answered/)).toBeNull();
  });

  it("is so after the app was closed too", async () => {
    const hub = joins("w");
    kept(hub);
    await open();
    await pass(60_000);
    expect(await unanswered()).toBeDefined();
    expect(sentTo(hub)).toEqual([]);
    await act(async () => void press("Send again"));
    expect(await within(talk()).findByText("w heard: Still there?")).toBeDefined();
    expect(sentTo(hub).map((f) => (f.desk as { message: string }).message)).toEqual([`${ID}2`]);
  });

  it("isn’t while a turn still runs, whoever began it", async () => {
    const hub = joins("w");
    kept(hub);
    hub.turn = { ref: "before", agent: "scout", id: "r", text: "Nearly" };
    await open();
    expect(await screen.findByText("Nearly")).toBeDefined();
    await pass(60_000);
    expect(screen.queryByText(/not answered/)).toBeNull();
  });

  it("goes as a new one where its failure was kept as its answer", async () => {
    const hub = joins("w");
    await open();
    await settled();
    hub.does.push({ fails: "The model broke.", row: true });
    await write("Try this");
    expect(await unanswered()).toBeDefined();
    await pass(30_000);
    expect(sentTo(hub)).toHaveLength(1);
    await act(async () => void press("Send again"));
    await waitFor(() => expect(hub.askedOf("scout")).toEqual(["Try this", "Try this"]));
    const [first, second] = sentTo(hub).map((f) => (f.desk as { message: string }).message);
    expect(second).not.toBe(first);
  });

  it("says why, when its failure was only said", async () => {
    const hub = joins("w");
    await open();
    await settled();
    hub.does.push({ fails: "The model broke.", row: false });
    await write("Try this");
    expect(await screen.findByText("Sent, but not answered: The model broke.")).toBeDefined();
    expect(waiting("w")).toEqual([]);
  });

  it("is so once the person stopped it", async () => {
    const hub = joins("w");
    await open();
    await settled();
    hub.does.push("works");
    await write("Count to a million");
    await within(talk()).findByText("Count to a million");
    press("Stop Scout");
    press("Stop");
    expect(await screen.findByText("You asked Scout to stop.")).toBeDefined();
    expect(hub.heard.at(-1)).toMatchObject({ type: "cancel", session_id: "w-scout" });
    expect(screen.queryByText(/not answered/)).toBeNull();
    await pass(5_000);
    expect(await unanswered()).toBeDefined();
    expect(sentTo(hub)).toHaveLength(1);
  });

  it("goes as a new one where the workspace won’t take the same one up again", async () => {
    const hub = joins("w");
    await open();
    await settled();
    hub.does.push("works");
    await write("Look into it");
    await within(talk()).findByText("Look into it");
    press("Stop Scout");
    press("Stop");
    await pass(5_000);
    hub.answeredUnseen.add(hub.saidWith("scout")[0]!.client_id!);
    await act(async () => void press("Send again"));
    expect(await screen.findByText(/^Seeing whether Scout is still working/)).toBeDefined();
    await pass(10_000);
    expect(sentTo(hub)).toHaveLength(2);
    await pass(10_000);
    expect(await within(talk()).findByText("w heard: Look into it")).toBeDefined();
    expect(hub.askedOf("scout")).toEqual(["Look into it", "Look into it"]);
    expect(sentTo(hub)).toHaveLength(3);
  });

  it.each([
    ["nothing", null],
    ["a reaction", { reacts_to: "it" }],
    ["a note", { note: true }],
  ])("doesn’t go as a new one while the turn that was to stop still runs, with %s after it", async (_, mark) => {
    const hub = joins("w");
    await open();
    await settled();
    hub.does.push("works");
    await write("Pay the invoice");
    await within(talk()).findByText("Pay the invoice");
    if (mark) hub.keep("scout", { text: "👍", mark: mark as never });
    hub.stops = false;
    press("Stop Scout");
    press("Stop");
    await pass(5_000);
    expect(await unanswered()).toBeDefined();
    await act(async () => void press("Send again"));
    await pass(1_000);
    expect(await screen.findByRole("button", { name: "Stop Scout" })).toBeDefined();
    await has(() => {
      hub.write("Paid");
      hub.end();
    });
    await pass(60_000);
    expect(within(talk()).getByText("Paid")).toBeDefined();
    expect(hub.askedOf("scout")).toEqual(["Pay the invoice"]);
    expect(new Set(sentTo(hub).map((f) => (f.desk as { message: string }).message)).size).toBe(1);
  });

  it("goes before what was written while that was found out", async () => {
    const hub = joins("w");
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => void press("Send again"));
    await screen.findByText(/^Seeing whether/);
    await write("And another thing");
    await write("And one more");
    await pass(5_000);
    expect(sentTo(hub)).toHaveLength(1);
    await pass(40_000);
    expect(hub.askedOf("scout")).toEqual(["Still there?", "Still there?", "And another thing", "And one more"]);
    expect(waiting("w")).toEqual([]);
  });

  it.each(["the conversation can’t be read", "the workspace can’t be reached"])("still does when %s for a while", async (what) => {
    const hub = joins("w");
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => void press("Send again"));
    await screen.findByText(/^Seeing whether/);
    await write("And another thing");
    if (what.startsWith("the workspace")) {
      native.unreached.add("w");
      await has(() => native.setWorkspace("w", { state: "unreachable" }));
    } else hub.fails = { status: 500, body: { error: "It broke." } };
    await pass(100_000);
    expect(sentTo(hub)).toHaveLength(1);
    native.unreached.delete("w");
    hub.fails = null;
    await pass(150_000);
    expect(hub.askedOf("scout")).toEqual(["Still there?", "Still there?", "And another thing"]);
    expect(waiting("w")).toEqual([]);
  });

  it("isn’t sent once it was answered while the new one was turned away", async () => {
    const hub = joins("w");
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => void press("Send again"));
    await screen.findByText(/^Seeing whether/);
    hub.does.push("busy");
    for (let s = 0; s < 60 && sentTo(hub).length < 2; s++) await pass(1_000);
    expect(sentTo(hub)).toHaveLength(2);
    hub.keep("scout", { text: "I am" });
    await pass(60_000);
    expect(sentTo(hub)).toHaveLength(2);
    expect(waiting("w")).toEqual([]);
  });

  /** Has it asked for again, while its agent works on something else. */
  const duringAnother = async (hub: RemoteHub): Promise<void> => {
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => void press("Send again"));
    await screen.findByText(/^Seeing whether/);
    await has(() => hub.begin("scout", "another"));
    await pass(40_000);
    expect(screen.getByText(/^Seeing whether/)).toBeDefined();
    expect(sentTo(hub)).toHaveLength(1);
  };

  it.each([
    ["with nothing for it", null, ["Still there?", "Still there?"]],
    ["with its answer", "I am", ["Still there?"]],
  ])("waits, on the same connection, while a turn runs that ends %s", async (_how, says, asked) => {
    const hub = joins("w");
    const real = native.hubs.get("w")!;
    let opened = 0;
    native.hubs.set("w", { ...real, socket: (path, say) => (path.startsWith("/ws?") && opened++, real.socket!(path, say)) });
    await duringAnother(hub);
    const before = opened;
    await pass(60_000);
    expect(opened).toBe(before);
    await has(() => {
      if (says) hub.write(says);
      hub.end();
    });
    await pass(60_000);
    expect(hub.askedOf("scout")).toEqual(asked);
    expect(waiting("w")).toEqual([]);
  });

  it("goes once a turn gone silent is found to be over, though the workspace answers each ping", async () => {
    const hub = joins("w");
    await duringAnother(hub);
    hub.turn = null;
    await pass(180_000);
    expect(hub.askedOf("scout")).toEqual(["Still there?", "Still there?"]);
  });

  it.each(["another", undefined])("waits for a turn that only says it still runs, on the same connection: %s", async (turn_ref) => {
    const hub = joins("w");
    const real = native.hubs.get("w")!;
    let opened = 0;
    native.hubs.set("w", { ...real, socket: (path, say) => (path.startsWith("/ws?") && opened++, real.socket!(path, say)) });
    await duringAnother(hub);
    if (!turn_ref) {
      await has(() => hub.end());
      hub.turn = null;
    }
    const before = opened;
    for (let s = 0; s < 300; s += 15) {
      await has(() => hub.say("scout", { type: "turn_alive", turn_ref }));
      await pass(15_000);
    }
    expect(opened).toBe(before);
    expect(sentTo(hub)).toHaveLength(1);
  });

  it("loses nothing of a turn that says nothing for long, then goes on", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("works");
    await write("Take your time");
    await has(() => hub.write("Half of it, "));
    await pass(300_000);
    expect(within(talk()).getByText("Half of it,")).toBeDefined();
    expect(screen.getByRole("button", { name: "Stop Scout" })).toBeDefined();
    await has(() => {
      hub.write("and the rest");
      hub.end();
    });
    await pass(1_000);
    expect(within(talk()).getAllByText("Half of it, and the rest")).toHaveLength(1);
    expect(sentTo(hub)).toHaveLength(1);
  });

  const GONE_ON = "It wasn’t sent again, as the conversation has gone on since.";

  it.each([
    ["while that was found out", false],
    ["before it was tried again", true],
  ])("says that it isn’t sent when the conversation has gone on %s, until the person writes", async (_when, isGivenBack) => {
    const hub = joins("w");
    await duringAnother(hub);
    if (isGivenBack) {
      vi.setSystemTime(Date.now() + 86_400_000);
      await pass(60_000);
    }
    hub.keep("scout", { from: "user", text: "Said at my desk", client_id: `${ID}8` });
    hub.keep("scout", { text: "Heard you there" });
    await has(() => hub.end());
    if (isGivenBack) await act(async () => void press("Try again"));
    await pass(60_000);
    expect(screen.getByText(GONE_ON)).toBeDefined();
    expect(waiting("w")).toEqual([]);
    expect(sentTo(hub)).toHaveLength(1);
    await write("Then this");
    expect(screen.queryByText(GONE_ON)).toBeNull();
    await waitFor(() => expect(sentTo(hub)).toHaveLength(2));
  });

  it("says so though something written meanwhile goes right after", async () => {
    const hub = joins("w");
    await duringAnother(hub);
    await write("Behind it");
    hub.keep("scout", { from: "user", text: "Said at my desk", client_id: `${ID}8` });
    await has(() => hub.end());
    await pass(60_000);
    expect(hub.askedOf("scout")).toEqual(["Still there?", "Said at my desk", "Behind it"]);
    expect(screen.getByText(GONE_ON)).toBeDefined();
  });

  it("says nothing of it when it was simply answered", async () => {
    const hub = joins("w");
    await duringAnother(hub);
    await has(() => {
      hub.write("I am");
      hub.end();
    });
    await pass(1_000);
    expect(waiting("w")).toEqual([]);
    expect(screen.queryByText(GONE_ON)).toBeNull();
  });

  it("can be let go of while a turn runs", async () => {
    const hub = joins("w");
    await duringAnother(hub);
    await act(async () => void press("Don’t send"));
    expect(waiting("w")).toEqual([]);
    await has(() => hub.end());
    await pass(60_000);
    expect(sentTo(hub)).toHaveLength(1);
  });

  it("is given back after a day of turns", async () => {
    const hub = joins("w");
    await duringAnother(hub);
    vi.setSystemTime(Date.now() + 86_400_000);
    await pass(60_000);
    expect(screen.getByText("Not sent: It waited for more than a day.")).toBeDefined();
  });

  it("still goes when the connection is lost as that is nearly found out", async () => {
    const hub = joins("w");
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => void press("Send again"));
    await screen.findByText(/^Seeing whether/);
    const real = native.hubs.get("w")!;
    const { useLines } = await import("./lines");
    let isNear = false;
    let isCut = false;
    useLines.subscribe((all) => (isNear ||= !!all["w/scout"]?.isSettled));
    native.hubs.set("w", {
      ...real,
      fetch: async (...asked) => {
        if (isNear && !isCut && asked[1].includes("/conversations/")) {
          isCut = true;
          setTimeout(() => native.cut("w"), 0);
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        return real.fetch(...asked);
      },
    });
    await pass(120_000);
    expect(isCut).toBe(true);
    expect(hub.askedOf("scout")).toEqual(["Still there?", "Still there?"]);
  });

  it.each(["lost on its way", "on its way as the app was closed"])("isn’t sent once it was answered while the new one was %s", async (how) => {
    const hub = joins("w");
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => void press("Send again"));
    await screen.findByText(/^Seeing whether/);
    const isLost = how.startsWith("lost");
    hub.does.push(isLost ? "lostBefore" : "silent");
    for (let s = 0; s < 60 && sentTo(hub).length < 2; s++) await pass(1_000);
    expect(sentTo(hub)).toHaveLength(2);
    if (!isLost) {
      expect(screen.getByText("Sending…")).toBeDefined();
      close!();
    }
    hub.keep("scout", { text: "I am" });
    if (!isLost) await open();
    await pass(60_000);
    expect(sentTo(hub)).toHaveLength(2);
    expect(waiting("w")).toEqual([]);
  });

  it("can be let go of once the new one was lost and a turn runs", async () => {
    const hub = joins("w");
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => void press("Send again"));
    hub.does.push("lostBefore");
    for (let s = 0; s < 60 && sentTo(hub).length < 2; s++) await pass(1_000);
    hub.begin("scout", "another");
    await pass(30_000);
    expect(screen.getByText(/^Seeing whether/)).toBeDefined();
    await act(async () => void press("Don’t send"));
    expect(waiting("w")).toEqual([]);
  });

  it("can be let go of while the workspace is away, and what was written meanwhile goes", async () => {
    const hub = joins("w");
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => void press("Send again"));
    await screen.findByText(/^Seeing whether/);
    native.unreached.add("w");
    await has(() => native.setWorkspace("w", { state: "unreachable" }));
    await write("And another thing");
    await pass(40_000);
    await act(async () => void fireEvent.click(screen.getAllByRole("button", { name: "Don’t send" })[0]!));
    expect(screen.queryByText(/^Seeing whether/)).toBeNull();
    native.unreached.delete("w");
    await pass(150_000);
    expect(hub.askedOf("scout")).toEqual(["Still there?", "And another thing"]);
  });

  it.each([true, false])("is still seen to after the app was closed; answered meanwhile: %s", async (isAnswered) => {
    const hub = joins("w");
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => void press("Send again"));
    await screen.findByText(/^Seeing whether/);
    await write("And another thing");
    close!();
    if (isAnswered) hub.keep("scout", { text: "I am" });
    await open();
    await pass(60_000);
    expect(hub.askedOf("scout")).toEqual(["Still there?", ...(isAnswered ? [] : ["Still there?"]), "And another thing"]);
    expect(waiting("w")).toEqual([]);
  });

  it("is given back when that could be told only after a day", async () => {
    const hub = joins("w");
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => void press("Send again"));
    await screen.findByText(/^Seeing whether/);
    hub.fails = { status: 500, body: { error: "It broke." } };
    await pass(30_000);
    vi.setSystemTime(Date.now() + 86_400_000);
    hub.fails = null;
    await pass(60_000);
    expect(sentTo(hub)).toHaveLength(1);
    expect(screen.getByText("Not sent: It waited for more than a day.")).toBeDefined();
  });

  it("is given up when its agent is gone meanwhile", async () => {
    const hub = joins("w", {}, [{ id: "scout", name: "Scout", default: true }, { id: "ledger", name: "Ledger" }]);
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => void press("Send again"));
    await screen.findByText(/^Seeing whether/);
    hub.agents = hub.agents.slice(1);
    await pass(30_000);
    expect(screen.queryByText(/^Seeing whether/)).toBeNull();
    expect(sentTo(hub)).toHaveLength(1);
    expect(hub.connectedTo("scout")).toBe(0);
  });

  it("holds up nothing written meanwhile when it needn’t go", async () => {
    const hub = joins("w");
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => void press("Send again"));
    await screen.findByText(/^Seeing whether/);
    await write("And another thing");
    hub.keep("scout", { text: "I am" });
    await pass(40_000);
    expect(hub.askedOf("scout")).toEqual(["Still there?", "And another thing"]);
  });

  it("that was answered meanwhile only has its answer shown", async () => {
    const hub = joins("w");
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.keep("scout", { text: "I am" });
    await act(async () => void press("Send again"));
    expect(await within(talk()).findByText("I am")).toBeDefined();
    expect(screen.queryByText(/^Seeing whether/)).toBeNull();
    await pass(60_000);
    expect(sentTo(hub)).toHaveLength(1);
  });

  it("isn’t sent as a new one when it can’t be told whether a turn runs", async () => {
    const hub = joins("w");
    kept(hub);
    await open();
    await screen.findByText("Still there?");
    await pass(16_000);
    hub.answeredUnseen.add(`${ID}2`);
    await act(async () => {
      press("Send again");
      hub.fails = { status: 500, body: { error: "It broke." } };
    });
    await pass(90_000);
    hub.fails = null;
    expect(sentTo(hub)).toHaveLength(1);
  });

  it("shows an answer that came though it was asked to stop", async () => {
    const hub = joins("w");
    await open();
    await settled();
    hub.does.push("works");
    await write("Count");
    await within(talk()).findByText("Count");
    hub.stops = false;
    press("Stop Scout");
    press("Stop");
    await pass(5_000);
    expect(await unanswered()).toBeDefined();
    await has(() => {
      hub.write("One, two");
      hub.end();
    });
    expect(await within(talk()).findByText("One, two")).toBeDefined();
    expect(screen.queryByText(/not answered/)).toBeNull();
  });

  it("isn’t one answered in its thread, or moved to a channel", async () => {
    for (const mark of [{ starts_thread: true }, { moved: "work:x" }]) {
      const hub = joins(`w-${Object.keys(mark)[0]}`);
      hub.keep("scout", { from: "user", text: "Elsewhere", client_id: `${ID}3`, mark: mark as never });
      await open();
      await screen.findByText("Elsewhere");
      await pass(16_000);
      expect(screen.queryByText(/not answered/)).toBeNull();
      close!();
      native.workspaces = { ...native.workspaces, hubs: [] };
    }
  });

  it("isn’t sent again without what its workspace took out of it", async () => {
    const hub = joins("w");
    hub.keep("scout", { from: "user", text: "Use [REDACTED GITHUB_PAT] for it", client_id: `${ID}4` });
    await open();
    await pass(16_000);
    expect(await unanswered()).toBeDefined();
    expect(screen.getByText(/Write it again to send it/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  });

  it("isn’t what a boss took into work of its own, between two things it says", async () => {
    const hub = joins("w");
    hub.isBoss = true;
    await open();
    await settled();
    await write("Keep an eye on it");
    await within(talk()).findByText("Keep an eye on it");
    await has(() => {
      hub.say("scout", { type: "stream_start" });
      hub.say("scout", { type: "stream_delta", content: "Looking" });
      hub.say("scout", { type: "stream_end" });
    });
    await pass(60_000);
    expect(screen.queryByText(/not answered/)).toBeNull();
    expect(waiting("w")).toEqual([]);
    expect(sentTo(hub)).toHaveLength(1);
  });

  it("is the person’s to settle when it was stopped and isn’t there", async () => {
    const hub = joins("w");
    await open();
    await ready();
    hub.does.push("silent");
    hub.keepsStopped = false;
    await write("Never mind");
    press("Stop Scout");
    press("Stop");
    await pass(500);
    expect(screen.queryByText("May already have been sent")).toBeNull();
    await pass(10_000);
    expect(screen.getByText("May already have been sent")).toBeDefined();
    await pass(60_000);
    expect(sentTo(hub)).toHaveLength(1);
  });
});

describe("several places", () => {
  const both = async (): Promise<[RemoteHub, RemoteHub]> => {
    const hubs: [RemoteHub, RemoteHub] = [joins("a"), joins("b", { address: "https://hub.example.net" })];
    await open();
    await ready();
    return hubs;
  };
  const go = (host: string): void => {
    press(/Choose an agent/);
    const group = screen.getByRole("heading", { name: new RegExp(`${host}$`) }).closest("section")!;
    fireEvent.click(within(group).getByRole("button", { name: /^Scout/ }));
  };

  it("with agents and messages of the same ids mix nothing", async () => {
    const [a, b] = await both();
    a.does.push("works");
    await write("For the first");
    await within(talk()).findByText("For the first");
    await has(() => a.write("Only in the first"));
    go("example.net");
    await ready();
    expect(screen.queryByText("Only in the first")).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop Scout" })).toBeNull();
    await write("For the second");
    await waitFor(() => expect(b.askedOf("scout")).toEqual(["For the second"]));
    expect(a.askedOf("scout")).toEqual(["For the first"]);
  });

  it("of the same name are told apart by their address", async () => {
    await both();
    press(/Choose an agent/);
    expect(screen.getByRole("heading", { name: "Example Works · hub.example.com" })).toBeDefined();
    expect(screen.getByRole("heading", { name: "Example Works · hub.example.net" })).toBeDefined();
  });

  it("each say their own trouble, and the rest go on", async () => {
    const [a, b] = await both();
    a.does.push("works");
    await has(() => native.setWorkspace("b", { state: "signedOut" }));
    press(/Choose an agent/);
    expect(screen.getByText("Example Works signed this phone out")).toBeDefined();
    expect(screen.getByRole("button", { name: "Connect again" })).toBeDefined();
    press("Back");
    await write("Still fine");
    await waitFor(() => expect(a.askedOf("scout")).toEqual(["Still fine"]));
    await pass(120_000);
    expect(native.checked).not.toContain("b");
    expect(sentTo(b)).toEqual([]);
  });

  it("a workspace stands beside the computers, under a name of its own", async () => {
    native.add(computer("mac"), new SharedHub({ sam: nobody() }).as("sam"));
    joins("w", {}, [{ id: "desk", name: "Desk", default: true }]);
    await open();
    await screen.findByRole("navigation");
    tab(/Chat/);
    press(/Choose an agent/);
    const over = within(document.querySelector<HTMLElement>(".over")!);
    expect(await over.findByRole("heading", { name: "Sam’s MacBook" })).toBeDefined();
    expect(over.getByRole("heading", { name: "Example Works" })).toBeDefined();
    await waitFor(() => expect(over.getAllByRole("button", { name: /^Desk/ })).toHaveLength(2));
    expect(native.asked.filter((r) => r.path.startsWith("/api/desk/floor")).every((r) => r.computer === "mac")).toBe(true);
  });

  it("one disconnected leaves nothing of it here, and all of the other", async () => {
    const [a, b] = await both();
    b.does.push("busy");
    go("example.net");
    await ready();
    await write("Held for b");
    await screen.findByText(/it’s still busy/);
    go("example.com");
    await ready();
    await write("Said to a");
    await waitFor(() => expect(a.askedOf("scout")).toEqual(["Said to a"]));
    await pass(2_000);
    const { disconnectWorkspace } = await import("./native");
    await act(() => disconnectWorkspace("b"));
    await pass(20_000);
    expect([...native.saved.keys()].filter((key) => key.startsWith("b/"))).toEqual([]);
    expect([...native.saved.keys()].some((key) => key.startsWith("a/"))).toBe(true);
    expect(sentTo(b)).toHaveLength(1);
    const { useChats } = await import("./chat");
    expect(Object.keys(useChats.getState().outboxes)).toEqual(["a"]);
    const { useLines } = await import("./lines");
    expect(Object.keys(useLines.getState()).filter((key) => !key.startsWith("a/"))).toEqual([]);
  });

  it("a workspace whose list of agents can’t be read says so for itself alone", async () => {
    const [a] = [joins("a"), joins("b", { name: "Other Works" })];
    a.fails = { status: 500, body: { error: "It broke." } };
    await open();
    fireEvent.click(await screen.findByRole("button", { name: /Choose an agent/ }));
    await waitFor(() => expect(within(document.querySelector<HTMLElement>(".over")!).getByText("Your agents couldn’t be read")).toBeDefined());
    const over = within(document.querySelector<HTMLElement>(".over")!);
    expect(over.getAllByRole("button", { name: /^Scout/ })).toHaveLength(1);
  });
});

describe("a chat in a workspace followed without its screen", () => {
  it("is written to and answered", async () => {
    const hub = joins("w");
    await open();
    await ready();
    const [{ draft, follow, say }, { lineOf }] = await Promise.all([import("./chat"), import("./lines")]);
    cleanup();
    const stop = follow("w/scout");
    await pass(0);
    hub.does.push("works");
    draft("w/scout", "By voice");
    const said = say("w/scout");
    await pass(100);
    await said;
    await has(() => hub.write("Spoken"));
    expect(Object.values(lineOf("w/scout").turns).map((t) => t.text)).toEqual(["Spoken"]);
    stop();
    expect(lineOf("w/scout").features).toBeNull();
  });
});
