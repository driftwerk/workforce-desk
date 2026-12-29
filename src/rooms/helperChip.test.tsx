import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorkChannel } from "../chat/channels";
import { emptyConversation } from "../chat/conversation";
import { useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { FEATURES, type ChatMessage } from "../chat/types";
import { useDesk } from "../hub/store";
import { servePictures } from "../pictures/testing";
import { useUi } from "../shell/ui";
import { helperChild } from "../threads/testing";
import { useThreads } from "../threads/store";
import { DmThreadBody } from "./DmThread";
import { DirectMessage } from "./Rooms";

Element.prototype.scrollIntoView = () => {};

const BASE = "dw/wren";
const hub = { id: "dw", label: "Driftwerk", url: "https://dw", local: false, revision: "t" };
const agent = { hubId: "dw", id: "wren", name: "Wren", model: null, provider: null, isDefault: false };
const HELPERS = [FEATURES.stream, FEATURES.clientIds, FEATURES.dmThreads, FEATURES.workChannels, FEATURES.threadsAreHelpers];
const OLDER = HELPERS.filter((f) => f !== FEATURES.threadsAreHelpers);

const at = (min: number) => new Date(Date.UTC(2026, 11, 26, 9, min)).toISOString();
const msg = (id: string, min: number, over: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: "assistant", content: `said ${id}`, at: at(min), status: "complete", tools: [], ...over });
const ask = (id: string, min: number, content: string) => msg(id, min, { role: "user", content });
const answer = (id: string, to: string, min: number, content: string) => msg(id, min, { told: true, replyTo: to, content });
const read = (messages: ChatMessage[]) => ({ state: "ready" as const, messages, more: false, earlier: "idle" as const, loadedAt: at(59) });
const live = (features: string[]) => ({ ...emptyConversation(), connected: true, endsOwn: true, features: new Set<string>(features), messages: [] });

const MAIN = [
  ask("row-1", 0, "check the larkspur PRs and merge whatever is green"),
  answer("ans-1", "row-1", 30, "Merged 2, rebasing 2."),
  ask("row-2", 31, "what time is the vendor call tomorrow"),
];

const seed = (features: string[], channels: WorkChannel[], extra: Partial<ReturnType<typeof useChat.getState>> = {}) =>
  useChat.setState({
    hubs: [hub],
    roster: [agent],
    activeAgent: BASE,
    watchDm: () => undefined,
    release: () => undefined,
    loadChannels: async () => undefined,
    channels: { [BASE]: channels },
    threads: { [BASE]: [{ parent: "row-1", replies: 3, lastAt: at(20), authors: ["agent"], working: false }] },
    conversations: { [BASE]: live(features), [threadKey(BASE, "row-1")]: live(features), [threadKey(BASE, "row-2")]: live(features) },
    histories: { [BASE]: read(MAIN) },
    ...extra,
  });

const chip = () => screen.getByRole("button", { name: /Larkspur PRs|replies/ });

beforeEach(() => {
  servePictures();
  useDesk.setState({ view: "rooms", activeRoom: null, inbox: false, hub: null, detached: false });
  useUi.setState({ dmThreads: {} });
  useThreads.setState({ open: false, selected: null, named: null });
});
afterEach(cleanup);

describe("a helper's chip under your message in main", () => {
  it.each<[string, Partial<WorkChannel>, string, string]>([
    ["running", { running: true, replies: 2 }, "Larkspur PRs·running·Merged 2, rebasing 2.·3 replies", "tone-working"],
    ["needs you", { needs: 1, replies: 2 }, "Larkspur PRs·needs you·Merged 2, rebasing 2.·3 replies", "tone-blocked"],
    ["waiting", { queued: true }, "Larkspur PRs·waiting for a slot·Merged 2, rebasing 2.·1 reply", "tone-idle"],
    ["stopped", { paused: "stop", pausedSaid: "You stopped it at 14:20.", replies: 1 }, "Larkspur PRs·stopped·You stopped it at 14:20.·2 replies", "tone-idle"],
    ["failed", { paused: "failing", pausedSaid: "Its turns failed twice.", replies: 1 }, "Larkspur PRs·failed·Its turns failed twice.·2 replies", "tone-failed"],
    ["done", { state: "archived", replies: 4 }, "Larkspur PRs·done·Merged 2, rebasing 2.·5 replies", "tone-done"],
  ])("says it is %s", (_, over, says, tone) => {
    seed(HELPERS, [helperChild({ ...over, sessions: [], pr: null })]);
    render(<DirectMessage />);
    const button = chip();
    expect([...button.children].map((c) => c.textContent!.trim()).join("·")).toBe(says);
    expect(button.classList.contains(tone)).toBe(true);
  });

  it("names its sessions and pull request, and shows a helper with no thread listed yet", () => {
    seed(HELPERS, [helperChild({ running: true, sessions: [{ id: "s", name: "rebase", state: "working" }], pr: "https://git.example.com/acme/app/pull/482" })], { threads: { [BASE]: [] } });
    render(<DirectMessage />);
    expect(chip().textContent).toContain("1 session");
    expect(chip().textContent).toContain("PR #482");
  });

  it("says no count while it has no reply, its own notes never one", () => {
    seed([...HELPERS, FEATURES.threads], [helperChild({ running: true, replies: 4, sessions: [], pr: null })], {
      threads: { [BASE]: [] },
      histories: { [BASE]: read([MAIN[0]!, MAIN[2]!]) },
    });
    render(<DirectMessage />);
    expect([...chip().children].map((c) => c.textContent!.trim()).join("·")).toBe("Larkspur PRs·running");
    expect(chip().textContent).not.toMatch(/repl(y|ies)/);
  });

  it("opens its thread in the Threads view, by its name", () => {
    seed(HELPERS, [helperChild({ running: true })]);
    render(<DirectMessage />);
    fireEvent.click(chip());
    expect(useThreads.getState()).toMatchObject({ selected: { kind: "dm", hub: "dw", agent: "wren", parent: "row-1" }, named: "Larkspur PRs" });
    expect(chip().getAttribute("aria-current")).toBe("true");
    expect(useUi.getState().dmThreads[BASE]).toBeUndefined();
  });

  it("is today's chip on an older hub, its answers without a quote", () => {
    seed(OLDER, [helperChild({ running: true })]);
    render(<DirectMessage />);
    expect(screen.queryByRole("button", { name: /Larkspur PRs/ })).toBeNull();
    expect(screen.getByRole("button", { name: /3 replies/ }).classList.contains("helper-chip")).toBe(false);
    expect(screen.queryByText(/answering/)).toBeNull();
  });

  it("says in the header how many helpers work and need you", () => {
    seed(HELPERS, [helperChild({ running: true }), helperChild({ conversation: "c-2", anchor: "row-2", needs: 1 })]);
    render(<DirectMessage />);
    expect(screen.getByText(/1 helper working · 1 needs you/)).toBeTruthy();
  });
});

describe("a helper's chip on a message that started its thread", () => {
  it("is the helper's", () => {
    const started = [{ ...MAIN[0]!, startsThread: true }, ...MAIN.slice(1)];
    seed([...HELPERS, FEATURES.threadStarts], [helperChild({ running: true })], { histories: { [BASE]: read(started) } });
    render(<DirectMessage />);
    expect(chip().classList.contains("helper-chip")).toBe(true);
  });
});

describe("a helper's answer in main", () => {
  it("quotes Desk's own row where its helper is on one", () => {
    const own = [msg("row-9", 0, { content: "I'll watch the nightly build for you" }), answer("ans-9", "row-9", 5, "The nightly build is green.")];
    seed(HELPERS, [helperChild({ anchor: "row-9" })], { histories: { [BASE]: read(own) }, threads: { [BASE]: [] } });
    render(<DirectMessage />);
    expect(screen.getByRole("button", { name: /answering/ }).textContent).toBe("↳ answering I'll watch the nightly build for you");
  });

  it("quotes in a line the message it answers, opening its thread", () => {
    seed(HELPERS, [helperChild({ running: true })]);
    render(<DirectMessage />);
    const quote = screen.getByRole("button", { name: /answering/ });
    expect(quote.textContent).toBe("↳ answering Check the larkspur PRs and merge whatever…");
    expect(screen.getAllByText("Merged 2, rebasing 2.").filter((e) => !e.closest(".helper-chip"))).toHaveLength(1);
    fireEvent.click(quote);
    expect(useThreads.getState().selected).toMatchObject({ parent: "row-1" });
  });

  it("is shown in its thread too, once, among the replies by time", () => {
    seed(HELPERS, [helperChild({ running: true, replies: 2 })], {
      histories: {
        [BASE]: read(MAIN),
        [threadKey(BASE, "row-1")]: read([msg("t-1", 10, { content: "Looking at the four PRs." }), msg("t-2", 40, { content: "Rebased the second." }), msg("t-n", 41, { note: true, content: "a working note" })]),
      },
    });
    const { container } = render(<DmThreadBody agent={agent} hub={hub} parent="row-1" />);
    const said = [...container.querySelectorAll(".dm-list > .room-msg:not(.thread-first)")].map((m) => m.textContent ?? "");
    expect(said.findIndex((t) => t.includes("Merged 2, rebasing 2."))).toBe(1);
    expect(said.filter((t) => t.includes("Merged 2, rebasing 2."))).toHaveLength(1);
    expect(within(container.querySelector(".thread-count-rule") as HTMLElement).getByText("3 replies")).toBeTruthy();
  });
});

describe("a thread's count", () => {
  it("is the same on its chip and in its thread where the hub counts replies alone", () => {
    const H2 = [...HELPERS, FEATURES.threads];
    const extra: Partial<ReturnType<typeof useChat.getState>> = {
      threads: { [BASE]: [{ parent: "row-1", replies: 3, lastAt: at(40), authors: ["agent"], working: true }] },
      histories: {
        [BASE]: read(MAIN),
        [threadKey(BASE, "row-1")]: read([msg("t-1", 10), msg("t-2", 40), msg("t-n", 41, { note: true })]),
      },
    };
    seed(H2, [helperChild({ running: true, replies: 2 })], extra);
    render(<DirectMessage />);
    expect(chip().textContent).toContain("3 replies");
    cleanup();
    seed(H2, [helperChild({ running: true, replies: 2 })], extra);
    const { container } = render(<DmThreadBody agent={agent} hub={hub} parent="row-1" />);
    expect(container.querySelector(".thread-count-rule")!.textContent).toContain("3 replies");
  });

  it("says no replies yet for a thread of notes alone, whatever its hub counted", () => {
    seed(HELPERS, [], {
      threads: { [BASE]: [{ parent: "row-2", replies: 2, lastAt: at(33), authors: ["agent"], working: false }] },
      histories: { [BASE]: read(MAIN), [threadKey(BASE, "row-2")]: read([msg("n-1", 32, { note: true }), msg("n-2", 33, { notice: "turn_end" })]) },
    });
    const { container } = render(<DmThreadBody agent={agent} hub={hub} parent="row-2" />);
    expect(container.querySelector(".thread-count-rule")!.textContent).toContain("No replies yet");
  });

  it("never counts a note, on an older hub too", () => {
    seed(OLDER, [], {
      threads: { [BASE]: [{ parent: "row-2", replies: 2, lastAt: at(33), authors: ["agent"], working: false }] },
      histories: { [BASE]: read(MAIN), [threadKey(BASE, "row-2")]: read([msg("r-1", 32), msg("n-1", 33, { note: true })]) },
    });
    const { container } = render(<DmThreadBody agent={agent} hub={hub} parent="row-2" />);
    expect(container.querySelector(".thread-count-rule")!.textContent).toContain("1 reply");
  });

  it("goes by its hub's count while earlier replies are still to read", () => {
    seed(OLDER, [], {
      threads: { [BASE]: [{ parent: "row-2", replies: 7, lastAt: at(33), authors: ["agent"], working: false }] },
      histories: { [BASE]: read(MAIN), [threadKey(BASE, "row-2")]: { ...read([msg("r-1", 32)]), more: true } },
    });
    const { container } = render(<DmThreadBody agent={agent} hub={hub} parent="row-2" />);
    expect(container.querySelector(".thread-count-rule")!.textContent).toContain("7 replies");
  });
});

describe("replying in a helper's thread", () => {
  it("goes to the thread, which its hub hands the helper, and offers no copy to the chat", () => {
    const sent: [string, string][] = [];
    seed(HELPERS, [helperChild({ running: true })], { send: (key: string, text: string) => (sent.push([key, text]), true) });
    render(<DmThreadBody agent={agent} hub={hub} parent="row-1" />);
    expect(screen.queryByText("Also send to the chat")).toBeNull();
    const box = screen.getByPlaceholderText("Reply in thread");
    fireEvent.change(box, { target: { value: "squash it" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(sent).toEqual([[threadKey(BASE, "row-1"), "squash it"]]);
  });
});
