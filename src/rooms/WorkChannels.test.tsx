import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkChannel } from "../chat/channels";
import { emptyConversation, reduce } from "../chat/conversation";
import { useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { FEATURES, type ChatMessage, type ServerMessage } from "../chat/types";
import { useDesk } from "../hub/store";
import { SearchMemory } from "../memory/SearchMemory";
import { servePictures } from "../pictures/testing";
import { useSettings } from "../settings/store";
import { useUi } from "../shell/ui";
import { useThreads } from "../threads/store";
import { useBossUpdatesOf } from "./bossState";
import { DirectMessage } from "./Rooms";
import { DmThreadPanel, openDmThread } from "./DmThread";
import { PaneWork, SideWork, WorkSplit } from "./WorkChannels";

// A boss's Work list: main and its channels in a column beside the DM,
// each row saying where its work stands, the one picked shown in main's
// place, ⌥↑ and ⌥↓ stepping through them and ⌘K going to them.

const draws = { composer: 0 };

vi.mock("@workforce/rich", () => ({
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
  RichMarkdown: ({ text }: { text: string }) => text,
}));
// Drawn by the DM's composer alone, each time it is.
vi.mock("./ComposerMore", async (orig) => {
  const m = await orig<typeof import("./ComposerMore")>();
  return {
    ...m,
    ComposerMore: (p: Parameters<typeof m.ComposerMore>[0]) => {
      draws.composer++;
      return <m.ComposerMore {...p} />;
    },
  };
});

Element.prototype.scrollIntoView = () => {};

const BASE = "dw/allan";
const hub = { id: "dw", label: "Driftwerk", url: "https://dw", local: false, revision: "t" };
const agent = { hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };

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

const BILLING = channel("row-1", "Billing export", { running: true });
const FLAKY = channel("row-2", "Flaky checkout test", { queued: true });
const RELEASE = channel("row-3", "Friday's release", { needs: 2 });
const LOGIN = channel("row-4", "Login copy", { state: "done", doneEvidence: "PR #676 merged" });
const CHANNELS = [BILLING, FLAKY, RELEASE, LOGIN, channel("row-5", "A plain thread", { item: null })];

const kept = (id: string, i: number): ChatMessage => ({
  id,
  role: i % 2 ? "assistant" : "user",
  content: `message ${id}`,
  at: new Date(Date.UTC(2026, 11, 18, 9, 0, i)).toISOString(),
  status: "complete",
  tools: [],
});
const read = (messages: ChatMessage[]) => ({ state: "ready" as const, messages, more: false, earlier: "idle" as const, loadedAt: "2026-12-18T10:00:00.000Z" });
const FEATURED = [FEATURES.stream, FEATURES.clientIds, FEATURES.dmThreads, FEATURES.workChannels];
const live = () => ({ ...emptyConversation(), connected: true, endsOwn: true, features: new Set<string>(FEATURED), messages: [] });

/** Frame `m` of conversation `key`'s running turn, as the hub sends it. */
const frame = (key: string, m: Partial<ServerMessage>) =>
  act(() =>
    useChat.setState((s) => ({
      conversations: { ...s.conversations, [key]: reduce(s.conversations[key] ?? live(), { session_id: key, turn_ref: `r-${key}`, ...m } as ServerMessage) },
    })),
  );

const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));

const shown = async (channels: WorkChannel[] | undefined = CHANNELS) => {
  const anchors = CHANNELS.map((c) => c.anchor);
  useChat.setState({
    channels: channels ? { [BASE]: channels } : {},
    conversations: Object.fromEntries([BASE, ...anchors.map((a) => threadKey(BASE, a))].map((k) => [k, live()])),
    histories: {
      [BASE]: read(Array.from({ length: 6 }, (_, i) => kept(`h${i}`, i))),
      ...Object.fromEntries(anchors.map((a, i) => [threadKey(BASE, a), read([kept(a, 0), kept(`t${i}`, 1)])])),
    },
  });
  const view = render(<WorkSplit base={BASE} main={<DirectMessage />} />);
  await settle();
  draws.composer = 0;
  return view;
};

const mainBox = () => screen.getByPlaceholderText(/Allan/);
const column = () => screen.getByRole("complementary", { name: "Allan’s work" });
const row = (name: RegExp | string) => within(column()).getByRole("button", { name });
const current = () => within(column()).getAllByRole("button").find((b) => b.getAttribute("aria-current") === "true");
const opened = () => useUi.getState().channels[BASE] ?? null;
/** The window `narrow` (under 980px) or not, as matchMedia says. */
const windowNarrow = (narrow: boolean) =>
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: narrow && q.startsWith("(max-width"), addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
const step = (key: "ArrowUp" | "ArrowDown", target: Element | Window = window) =>
  act(() => void fireEvent.keyDown(target, { key, code: key, altKey: true }));

beforeEach(() => {
  servePictures();
  useDesk.setState({ view: "rooms", activeRoom: null, inbox: false, hub: null });
  useUi.setState({ channels: {}, workDoneOpen: {}, dmThreads: {} });
  useThreads.setState({ open: false, selected: null });
  useChat.setState({
    hubs: [hub],
    roster: [agent],
    activeAgent: BASE,
    watchDm: () => undefined,
    release: () => undefined,
    loadChannels: async () => undefined,
  });
});
afterEach(cleanup);

describe("a boss's Work list", () => {
  it("isn't there while the boss has no work channels", async () => {
    await shown([channel("row-5", "A plain thread", { item: null })]);
    expect(screen.queryByRole("complementary", { name: "Allan’s work" })).toBeNull();
    expect(mainBox()).toBeTruthy();
  });

  it("lists main, then what needs you, what's working, and what's done folded, each saying where it stands", async () => {
    await shown();
    const groups = within(column()).getAllByRole("group").map((g) => g.getAttribute("aria-label"));
    expect(groups).toEqual(["Needs you", "Working", "Done"]);
    expect(within(within(column()).getByRole("group", { name: "Needs you" })).getByText("2 need you")).toBeTruthy();
    expect(row(/Billing export/).textContent).toContain("thinking");
    expect(row(/Billing export/).querySelector(".dot-working")).toBeTruthy();
    expect(row(/Flaky checkout test/).textContent).toContain("queued · 1 channel is working");
    expect(row(/Friday's release/).querySelector(".dot-blocked")).toBeTruthy();
    expect(within(column()).queryByRole("button", { name: /A plain thread/ })).toBeNull();
    expect(within(column()).queryByRole("button", { name: /Login copy/ })).toBeNull();
    fireEvent.click(within(column()).getByRole("button", { name: /Done/, expanded: false }));
    expect(row(/Login copy/).textContent).toContain("PR #676 merged");
    expect(current()).toBe(row(/Main/));
  });

  it("shows the channel picked in main's place, and goes back to main", async () => {
    await shown();
    fireEvent.click(row(/Billing export/));
    expect(opened()).toBe("row-1");
    expect(screen.getByRole("heading", { name: "Billing export" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Message #Billing export" })).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Allan/)).toBeNull();
    expect(screen.queryByLabelText(/Also send to the chat/)).toBeNull();
    expect(current()).toBe(row(/Billing export/));
    fireEvent.click(screen.getByRole("button", { name: "Allan · Main" }));
    expect(opened()).toBeNull();
    expect(mainBox()).toBeTruthy();
  });

  it("keeps main's conversation as it was when the column first shows", async () => {
    await shown(undefined);
    const box = mainBox();
    fireEvent.change(box, { target: { value: "half a thought" } });
    act(() => useChat.setState((s) => ({ channels: { ...s.channels, [BASE]: CHANNELS } })));
    expect(column()).toBeTruthy();
    expect(mainBox()).toBe(box);
    expect((box as HTMLTextAreaElement).value).toBe("half a thought");
  });

  it("keeps what you were writing in main while a channel shows", async () => {
    await shown();
    fireEvent.change(mainBox(), { target: { value: "half a thought" } });
    fireEvent.click(row(/Billing export/));
    fireEvent.click(screen.getByRole("button", { name: "Allan · Main" }));
    expect((mainBox() as HTMLTextAreaElement).value).toBe("half a thought");
  });

  it("opens a channel's thread in main's place, never beside it as well", async () => {
    await shown();
    useUi.getState().setDmThread(BASE, "row-1");
    openDmThread(BASE, "row-2");
    expect(opened()).toBe("row-2");
    expect(useUi.getState().dmThreads[BASE]).toBe("row-1");
    fireEvent.click(row(/Billing export/));
    expect(useUi.getState().dmThreads[BASE]).toBeUndefined();
    openDmThread(BASE, "row-5");
    expect(useUi.getState().dmThreads[BASE]).toBeUndefined();
    expect(useThreads.getState().selected).toMatchObject({ parent: "row-5" });
    expect(opened()).toBe("row-1");
  });

  it("opens a plain thread in the Threads view where its hub's threads are helpers, a channel's still in main's place", async () => {
    await shown();
    useChat.setState((s) => ({ conversations: { ...s.conversations, [BASE]: { ...s.conversations[BASE]!, features: new Set([...FEATURED, FEATURES.threadsAreHelpers]) } } }));
    openDmThread(BASE, "row-5");
    expect(useThreads.getState()).toMatchObject({ selected: { kind: "dm", hub: "dw", agent: "allan", parent: "row-5" } });
    expect(useUi.getState().dmThreads[BASE]).toBeUndefined();
    act(() => openDmThread(BASE, "row-1"));
    expect(opened()).toBe("row-1");
  });

  it("lets a plain thread copy its reply to the chat for a boss with channels on, though Always reply in a thread was chosen", async () => {
    useSettings.setState({ threadReplies: [BASE] });
    await shown();
    const starts = { ...live(), features: new Set<string>([...FEATURED, FEATURES.threadStarts]) };
    const updates = (channels: string) => ({
      [BASE]: {
        settings: { channels },
        preset: null,
        options: ["channels"],
        nextRoundup: null,
        held: { roundup: 0, kept: 0, needsYou: 0 },
        quietNow: false,
        store: "config" as const,
      },
    });
    act(() => {
      useChat.setState((s) => ({ conversations: { ...s.conversations, [BASE]: starts } }));
      useBossUpdatesOf.setState(updates("on"));
    });
    render(<DmThreadPanel agent={agent} hub={hub} parent="row-5" />);
    try {
      expect(await screen.findByLabelText(/Also send to the chat/)).toBeTruthy();
      act(() => useBossUpdatesOf.setState(updates("off")));
      expect(screen.queryByLabelText(/Also send to the chat/)).toBeNull();
    } finally {
      useSettings.setState({ threadReplies: [] });
      useBossUpdatesOf.setState({}, true);
    }
  });

  it("never marks the channel open unread", async () => {
    await shown(CHANNELS.map((c) => ({ ...c, lastAt: "2026-12-18T10:00:00Z" })));
    expect(row(/Flaky checkout test/).classList.contains("unread")).toBe(true);
    fireEvent.click(row(/Flaky checkout test/));
    expect(row(/Flaky checkout test/).classList.contains("unread")).toBe(false);
  });

  it("never offers to edit, delete or start a thread on your words moved to a channel", async () => {
    await shown();
    const features = new Set<string>([...FEATURED, FEATURES.edit, FEATURES.delete]);
    act(() =>
      useChat.setState((s) => ({
        conversations: { ...s.conversations, [BASE]: { ...s.conversations[BASE]!, features } },
        histories: { ...s.histories, [BASE]: read([kept("h0", 0), kept("h1", 1), { ...kept("h2", 2), content: "Moved to #Billing export.", moved: "c-row-1" }]) },
      })),
    );
    const moved = screen.getByText("Moved to #Billing export.").closest(".room-msg") as HTMLElement;
    expect(within(moved).queryByRole("toolbar")).toBeNull();
    const before = screen.getByText("message h0").closest(".room-msg") as HTMLElement;
    expect(within(before).getByRole("button", { name: "Edit" })).toBeTruthy();
  });

  it("marks main while the channel last opened isn't listed", async () => {
    useUi.getState().setChannel(BASE, "row-gone");
    await shown();
    expect(current()).toBe(row(/Main/));
    expect(mainBox()).toBeTruthy();
  });

  it("steps through it with ⌥↑ and ⌥↓, from the composer too, staying at either end", async () => {
    await shown();
    step("ArrowUp");
    expect(opened()).toBeNull();
    step("ArrowDown");
    expect(opened()).toBe("row-3");
    step("ArrowDown");
    expect(opened()).toBe("row-1");
    step("ArrowDown", screen.getByRole("textbox", { name: "Message #Billing export" }));
    expect(opened()).toBe("row-2");
    step("ArrowDown");
    expect(opened()).toBe("row-2");
    step("ArrowUp");
    expect(opened()).toBe("row-1");
  });

  it("leaves ⌥↑ and ⌥↓ to the control they were pressed in when it takes them", async () => {
    await shown();
    const row = document.createElement("button");
    row.addEventListener("keydown", (e) => e.preventDefault());
    document.body.append(row);
    step("ArrowDown", row);
    expect(opened()).toBeNull();
    row.remove();
  });

  it("shows a channel thinking in its row alone, never drawing main's box you type in", async () => {
    await shown();
    const key = threadKey(BASE, FLAKY.anchor);
    frame(key, { type: "user_message", content: "go", id: "u1" });
    frame(key, { type: "typing" });
    for (let i = 0; i < 5; i++) {
      frame(key, { type: "tool_start", content: `desk_sessions: read ${i}` });
      frame(key, { type: "tool_end", content: "desk_sessions (12ms, ok)" });
    }
    expect(row(/Flaky checkout test/).querySelector(".work-row-thinking")).toBeTruthy();
    expect(row(/Flaky checkout test/).querySelector(".dot-working")).toBeTruthy();
    expect(row(/^Main/).textContent).not.toContain("thinking");
    expect(draws.composer).toBe(0);
  });

  it("says main is thinking in its row", async () => {
    await shown();
    frame(BASE, { type: "user_message", content: "and the release?", id: "u2" });
    frame(BASE, { type: "typing" });
    expect(row(/^Main/).querySelector(".work-row-thinking")?.textContent).toMatch(/^thinking/);
  });
});

describe("⌘K over a boss's Work list", () => {
  it("lists its channels first, by what's typed, and goes to the one chosen", async () => {
    await shown();
    const onClose = vi.fn();
    render(<SearchMemory onClose={onClose} />);
    const jumps = () => within(screen.getByRole("listbox", { name: "Work channels" })).getAllByRole("option");
    expect(jumps().map((o) => o.textContent)).toEqual(["MainMain", "# Friday's releaseNeeds you", "# Billing exportWorking", "# Flaky checkout testWorking", "# Login copyDone"]);
    const box = screen.getByRole("combobox", { name: "Search what Desk remembers" });
    fireEvent.change(box, { target: { value: "flaky" } });
    expect(jumps()).toHaveLength(1);
    expect(box.getAttribute("aria-activedescendant")).toBe(jumps()[0]!.id);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(opened()).toBe("row-2");
    expect(onClose).toHaveBeenCalled();
  });

  it("lists none over a room", async () => {
    await shown();
    useDesk.setState({ activeRoom: "r1" });
    render(<SearchMemory onClose={() => undefined} />);
    expect(screen.queryByRole("listbox", { name: "Work channels" })).toBeNull();
  });
});

describe("a boss's Work list in a narrow window", () => {
  beforeEach(() => windowNarrow(true));
  afterEach(() => vi.unstubAllGlobals());

  it("folds the column away, still showing the channel picked in main's place and stepping with ⌥↑ and ⌥↓", async () => {
    await shown();
    expect(screen.queryByRole("complementary", { name: "Allan’s work" })).toBeNull();
    step("ArrowDown");
    expect(opened()).toBe("row-3");
    expect(screen.getByRole("heading", { name: "Friday's release" })).toBeTruthy();
    step("ArrowUp");
    expect(opened()).toBeNull();
  });

  it("nests the open boss's work in the sidebar, under its row, opening a channel in main's place", async () => {
    await shown();
    render(
      <ul>
        <SideWork base={BASE} name="Allan" />
      </ul>,
    );
    const nest = screen.getByRole("navigation", { name: "Allan’s work" });
    const names = () => within(nest).getAllByRole("button").map((b) => b.querySelector(".work-row-title, .work-label")?.textContent?.trim() ?? b.textContent);
    expect(names()).toEqual(["Main", "Friday's release", "Billing export", "Flaky checkout test", "Done1"]);
    expect(within(nest).queryByText("Needs you")).toBeNull();
    fireEvent.click(within(nest).getByRole("button", { name: /Billing export/ }));
    expect(opened()).toBe("row-1");
    expect(within(nest).getByRole("button", { name: /Billing export/ }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("heading", { name: "Billing export" })).toBeTruthy();
    fireEvent.click(within(nest).getByRole("button", { name: /^Done/ }));
    expect(within(nest).getByRole("button", { name: /Login copy/ })).toBeTruthy();
  });

  it("nests nothing for a boss not shown, nor in a wide window", async () => {
    await shown();
    act(() => useChat.setState({ activeAgent: "dw/other" }));
    const { unmount } = render(
      <ul>
        <SideWork base={BASE} name="Allan" />
      </ul>,
    );
    expect(screen.queryByRole("navigation", { name: "Allan’s work" })).toBeNull();
    unmount();
    act(() => useChat.setState({ activeAgent: BASE }));
    windowNarrow(false);
    render(
      <ul>
        <SideWork base={BASE} name="Allan" />
      </ul>,
    );
    expect(screen.queryByRole("navigation", { name: "Allan’s work" })).toBeNull();
  });
});

describe("a boss's Work list in a grid's pane", () => {
  const pane = async () => {
    await shown();
    cleanup();
    render(
      <PaneWork base={BASE}>
        <p>Allan’s DM</p>
      </PaneWork>,
    );
    await settle();
  };
  const switcher = () => screen.getByRole("button", { name: /^Allan’s work:/ });

  it("says where it is and how many need you elsewhere, at the top", async () => {
    await pane();
    expect(switcher().getAttribute("aria-label")).toBe("Allan’s work: Main, 2 need you elsewhere");
    expect(switcher().textContent).toContain("· 2 need you elsewhere");
    expect(screen.getByText("Allan’s DM")).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Allan’s work" })).toBeNull();
  });

  it("says one needing you elsewhere as one", async () => {
    await pane();
    act(() => useChat.setState((s) => ({ channels: { ...s.channels, [BASE]: [BILLING, { ...RELEASE, needs: 1 }] } })));
    expect(switcher().textContent).toContain("· 1 needs you elsewhere");
  });

  it("opens a channel picked from its list in the pane alone, and goes back to main there", async () => {
    await pane();
    fireEvent.click(switcher());
    fireEvent.click(within(screen.getByRole("navigation", { name: "Work channels" })).getByRole("button", { name: /Friday's release/ }));
    expect(screen.getByRole("heading", { name: "Friday's release" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Work channels" })).toBeNull();
    expect(switcher().getAttribute("aria-label")).toBe("Allan’s work: Friday's release");
    expect(opened()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Allan · Main/ }));
    expect(screen.getByText("Allan’s DM")).toBeTruthy();
  });

  it("leaves ⌥↑ and ⌥↓ to Rooms' own list", async () => {
    await pane();
    step("ArrowDown");
    expect(opened()).toBeNull();
    expect(screen.getByText("Allan’s DM")).toBeTruthy();
  });
});
