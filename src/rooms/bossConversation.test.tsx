import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyConversation, ownNotes, reduce, type ConversationState } from "../chat/conversation";
import { answeringIn, useChat, type History } from "../chat/store";
import { FEATURES, type ChatMessage, type HubAccount } from "../chat/types";
import { bossOf } from "../hub/client";
import { useDesk } from "../hub/store";
import type { BossStanding, BossState, BossWork } from "../hub/types";
import { deliveryNotice, dmNotice } from "../hubs/follow";
import type { Delivered } from "../hubs/link";
import { servePictures } from "../pictures/testing";
import { useReads } from "../unread/reads";
import {
  BOSS_STATE_EVERY_MS,
  readBossState,
  readBossWork,
  resumable,
  shownStanding,
  useBossState,
  useBossStates,
  useBossUpdatesOf,
  useBossWork,
  useBossWorks,
} from "./bossState";
import { NoticeRow, notesAway, wholeReplyOf } from "./BossConversation";
import { DmThreadPanel } from "./DmThread";
import { DirectMessage, Rooms, waitsInQueue } from "./Rooms";
import { bossKey, threadKey } from "../chat/thread";
import { useSettings } from "../settings/store";
import { NIGHT } from "../theme/builtin";
import { parsePropose, propose } from "../theme/proposal";
import { useProposals } from "../theme/proposals";
import { useUi } from "../shell/ui";
import { useThreads } from "../threads/store";

vi.mock("@workforce/rich", async (real) => ({
  ...(await real<typeof import("@workforce/rich")>()),
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
  RichMarkdown: ({ text }: { text: string }) => text,
}));

// jsdom doesn't lay anything out.
Element.prototype.scrollIntoView = () => {};

const HUB: HubAccount = { id: "dw", label: "Driftwerk", url: "https://dw", local: false, revision: "t" };

const standing = (over: Partial<BossStanding> = {}): BossStanding => ({
  scope: "main",
  doing: "waiting",
  paused: null,
  failures: 0,
  pending: 0,
  openWork: 0,
  openWatches: 0,
  said: "Nothing to do right now.",
  ...over,
});

const paused = (why: string, said: string): BossStanding =>
  standing({ doing: "paused", paused: { why, at: "2026-12-11T14:00:00Z", until: null }, said });

const conversation = (...conversations: BossStanding[]): BossState => ({ runtime: "conversation", conversations });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const msg = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: "assistant",
  content: "",
  at: "2026-12-11T14:00:00Z",
  status: "complete",
  tools: [],
  ...over,
});

/** The hub's answers: its banner's state, its resume, an empty work list,
 *  and `{}` for the rest. */
const serve = (state: () => Response, resumed: () => Response = () => json({ resumed: [] })) =>
  servePictures((url) =>
    url.pathname.endsWith("/state")
      ? state()
      : url.pathname.endsWith("/resume")
        ? resumed()
        : url.pathname.endsWith("/work")
          ? json({ runtime: "conversation", conversations: [] })
          : json({}),
  );

const reads = (fetch: ReturnType<typeof servePictures>) => fetch.mock.calls.filter((call: unknown[]) => String(call[0]).endsWith("/api/desk/boss/allan/state")).length;

const posts = (fetch: ReturnType<typeof servePictures>) =>
  fetch.mock.calls.filter((call: unknown[]) => (call[1] as RequestInit | undefined)?.method === "POST").map((call: unknown[]) => new URL(String(call[0])).pathname);

/** Allan's DM holding `messages`, and `live` as said since. */
const seed = (messages: ChatMessage[], live: ChatMessage[] = []) =>
  useChat.setState({
    hubs: [HUB],
    roster: [{ hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false }],
    activeAgent: "dw/allan",
    conversations: { "dw/allan": { ...emptyConversation(), connected: true, features: new Set([FEATURES.stream, FEATURES.clientIds]), messages: live } },
    histories: { "dw/allan": { state: "ready", messages, more: false, earlier: "idle", loadedAt: "2026-12-11T14:10:00Z" } satisfies History },
  });

const show = (messages: ChatMessage[], live: ChatMessage[] = []) => {
  seed(messages, live);
  return render(<Rooms />);
};

beforeEach(() => {
  useDesk.setState({ activeRoom: null, hub: null, detached: false });
  useThreads.setState({ open: false, selected: null });
  useBossStates.setState({}, true);
  useBossWorks.setState({}, true);
  useReads.setState({ local: {}, dms: {}, loaded: false });
});
afterEach(() => {
  cleanup();
  // Allan's DM, opened live, would go on reconnecting into the next test.
  useChat.getState().forget("dw/allan");
  vi.unstubAllGlobals();
});

describe("where a boss's conversation stands", () => {
  it("shows one paused first, then one running, and nothing of a classic boss", () => {
    const stopped = paused("stop", "Paused: you stopped me.");
    expect(shownStanding(conversation(standing(), standing({ doing: "running" }), stopped))).toBe(stopped);
    expect(shownStanding(conversation(standing(), standing({ doing: "running", said: "Working." })))?.said).toBe("Working.");
    expect(shownStanding(conversation())).toBeNull();
    expect(shownStanding({ runtime: "classic", conversations: [stopped] })).toBeNull();
    expect(shownStanding(null)).toBeNull();
    expect(shownStanding(undefined)).toBeNull();
  });

  it("is resumed, on an older hub, only from your Stop or failing turns", () => {
    expect(resumable(paused("stop", ""))).toBe(true);
    expect(resumable(paused("failing", ""))).toBe(true);
    for (const why of ["global_stop", "config", "plan", "limit", "budget", "runaway"]) expect(resumable(paused(why, ""))).toBe(false);
    expect(resumable(standing({ doing: "running" }))).toBe(false);
  });

  it("is resumed from each pause its hub says Resume lifts", () => {
    expect(resumable({ ...paused("runaway", ""), resumable: true })).toBe(true);
    expect(resumable({ ...paused("channels", ""), resumable: false })).toBe(false);
    expect(resumable({ ...standing({ doing: "running" }), resumable: true })).toBe(false);
  });
});

describe("reading it from the boss's hub", () => {
  it("is nothing where the hub has no such boss, is older, or won't say to this device", async () => {
    for (const status of [401, 403, 404, 405]) {
      serve(() => json({ error: "no_boss" }, status));
      expect(await bossOf(HUB, "allan").state()).toBeNull();
    }
    serve(() => new Response("<html></html>", { headers: { "content-type": "text/html" } }));
    expect(await bossOf(HUB, "allan").state()).toBeNull();
  });

  it("is read, and resumed, as you on the boss's own hub", async () => {
    const state = conversation(paused("stop", "Paused: you stopped me."));
    const fetch = serve(
      () => json({ agent: "allan", ...state }),
      () => json({ resumed: [{ scope: "main", why: "stop" }], stays: [{ scope: "g-1", said: "It stays paused until the setting that paused it changes back." }] }),
    );
    expect(await bossOf(HUB, "allan").state()).toEqual({ agent: "allan", ...state });
    expect(await bossOf(HUB, "allan").resume()).toEqual({ lifted: ["stop"], stays: ["It stays paused until the setting that paused it changes back."] });
    expect(posts(fetch)).toEqual(["/api/desk/boss/allan/resume"]);
  });

  it("says why a read failed for any other answer", async () => {
    serve(() => json({ error: "unavailable" }, 503));
    await expect(bossOf(HUB, "allan").state()).rejects.toThrow("unavailable");
  });
});

describe("a boss's DM as its conversation", () => {
  it("says under its header where it stands, and Resume lifts your Stop", async () => {
    let now = conversation(paused("stop", "Paused: you stopped me. Write to me, or resume, to go on."));
    const fetch = serve(
      () => json(now),
      () => {
        now = conversation(standing({ said: "Waiting on 2 watches." }));
        return json({ resumed: [{ scope: "main", why: "stop" }] });
      },
    );
    show([]);
    const banner = await screen.findByRole("status", { name: "Allan is paused" });
    expect(banner.textContent).toContain("Paused: you stopped me. Write to me, or resume, to go on.");
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect((await screen.findByRole("status", { name: "Where Allan is" })).textContent).toBe("Waiting on 2 watches.");
    expect(posts(fetch)).toEqual(["/api/desk/boss/allan/resume"]);
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  });

  it("folds its work list and watches above the conversation, as over a group", async () => {
    const listed: BossWork = {
      runtime: "conversation",
      conversations: [
        {
          scope: "main",
          work: [{ kind: "task", title: "Ship the export", detail: "", state: "open", holder: { kind: "boss" }, ticket: null, pr: null, waitsOn: null, dueAt: null, evidence: null, children: [] }],
          moreWork: 0,
          watches: [],
        },
      ],
    };
    servePictures((url) =>
      url.pathname.endsWith("/state") ? json(conversation(standing({ openWork: 1 }))) : url.pathname.endsWith("/work") ? json(listed) : json({}),
    );
    show([]);
    expect((await screen.findByText("Allan’s work here · 1 open")).closest("details")).toBeTruthy();
    expect(await screen.findByText("Ship the export")).toBeTruthy();
  });

  it("says why Resume failed, until the conversation is paused anew", async () => {
    serve(
      () => json(conversation(paused("stop", "Paused: you stopped me."))),
      () => json({ error: "unavailable" }, 503),
    );
    show([]);
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    expect((await screen.findByRole("alert")).textContent).toBeTruthy();
    act(() => useBossStates.setState({ "dw/allan": conversation(standing({ doing: "paused", paused: { why: "stop", at: "2026-12-11T15:00:00Z", until: null }, said: "Paused: you stopped me." })) }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers no Resume for a pause that lifts by itself, or when you write to it", async () => {
    serve(() => json(conversation(paused("runaway", 'Paused: I ran far more turns than usual. Say "go on" to let me continue.'))));
    show([]);
    expect((await screen.findByRole("status", { name: "Allan is paused" })).textContent).toContain('Say "go on"');
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  });

  it("shows working as a quiet line, never as paused", async () => {
    serve(() => json(conversation(standing({ doing: "running", said: "Working." }))));
    show([]);
    const line = await screen.findByRole("status", { name: "Where Allan is" });
    expect(line.textContent).toBe("Working.");
    expect(line.querySelector(".dot-working")).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Allan is paused" })).toBeNull();
  });

  it("shows the hub's notices as compact rows, opening to all they say", async () => {
    serve(() => json(conversation(standing())));
    const { container } = show([
      msg("n1", { content: "I'm failing to run: the plan is spent", delivery: "notice" }),
      msg("n2", { content: "Your weekly Claude plan is at 95%.\nRaise the limit or say 'go on'.", delivery: "notice" }),
    ]);
    await screen.findByRole("status", { name: "Where Allan is" });
    const rows = [...container.querySelectorAll(".dm-notice")];
    expect(rows.map((r) => r.querySelector(".ev-text summary, span.ev-text")?.textContent)).toEqual([
      "I'm failing to run: the plan is spent",
      "Your weekly Claude plan is at 95%.",
    ]);
    expect(rows[1]!.querySelector(".dm-notice-more")).toBeNull();
    const fold = rows[1]!.querySelector("details") as HTMLDetailsElement;
    fold.open = true;
    fireEvent(fold, new Event("toggle"));
    expect(fold.querySelector("summary")?.textContent).toBe("Show less");
    expect(rows[1]!.querySelector(".dm-notice-more.rich")?.textContent).toBe("Your weekly Claude plan is at 95%.\nRaise the limit or say 'go on'.");
    expect(container.querySelector("article.msg")).toBeNull();
  });

  it("shows each notice its conversation was given as a row of its kind, before where it stands is read", async () => {
    servePictures(() => json({})).mockImplementation(() => new Promise<Response>(() => {}));
    const { container } = show([
      msg("n1", { content: "Ticket 3 finished. Its reply:\nMerged PR #620.", delivery: "notice", notice: "turn_end" }),
      msg("n2", { content: "The push failed.", delivery: "notice", notice: "failed" }),
      msg("n3", { content: "Something new happened.", delivery: "notice", notice: "newer_kind" }),
      msg("n4", { content: "Your plan “Checkout v2” moved on.", delivery: "notice", notice: "plan" }),
    ]);
    const rows = [...container.querySelectorAll(".dm-notice")];
    expect(rows.map((r) => [r.querySelector(".dm-notice-kind")?.textContent ?? null, r.querySelector(".ev-dot")?.className])).toEqual([
      ["Finished · ", "ev-dot ev-done"],
      ["Failed · ", "ev-dot ev-failed"],
      [null, "ev-dot ev-manager"],
      ["Desk plan · ", "ev-dot ev-manager"],
    ]);
    expect(rows[0]!.querySelector("summary")?.textContent).toBe("Finished · Ticket 3 finished. Its reply:");
    expect(rows[1]!.querySelector("span.ev-text")?.textContent).toBe("Failed · The push failed.");
    const fold = rows[0]!.querySelector("details") as HTMLDetailsElement;
    fold.open = true;
    fireEvent(fold, new Event("toggle"));
    expect(fold.querySelector("summary")?.textContent).toBe("Finished · Show less");
    expect(fold.querySelector(".dm-notice-more.rich")?.textContent).toBe("Ticket 3 finished. Its reply:\nMerged PR #620.");
    expect(container.querySelector("article.msg")).toBeNull();
  });

  it("keeps a notice that carries a decision, with its Undo, as the boss's post", async () => {
    serve(() => json(conversation(standing())));
    const decision = { id: "d1", text: "told web to rebase", action: "Told web to rebase.", why: "Its branch was behind.", message: null, kind: "acted" as const, undo: "undo" as const };
    const { container } = show([msg("n1", { content: "Told web to rebase.", delivery: "notice", desk: { decisions: [decision] } })]);
    await screen.findByRole("status", { name: "Where Allan is" });
    expect(container.querySelector(".dm-notice")).toBeNull();
    expect(container.querySelector("article.msg .dec-action")?.textContent).toBe("Told web to rebase.");
    expect(screen.getByRole("button", { name: /^Undo/ })).toBeTruthy();
  });

  it("shows the boss's own words to you as a plain message, and an update as an update", async () => {
    serve(() => json(conversation(standing())));
    const { container } = show([msg("p1", { content: "The export is merged.", delivery: "update", told: true })]);
    await screen.findByRole("status", { name: "Where Allan is" });
    expect(container.querySelector("article.msg")?.textContent).toContain("The export is merged.");
    expect(container.querySelector(".msg-kind")).toBeNull();
    cleanup();
    useBossStates.setState({}, true);
    serve(() => json({ runtime: "classic", conversations: [] }));
    const classic = show([msg("p1", { content: "The export is merged.", delivery: "update" })]);
    await waitFor(() => expect(useBossStates.getState()["dw/allan"]?.runtime).toBe("classic"));
    expect(classic.container.querySelector(".msg-kind")?.textContent?.trim()).toBe("update");
  });

  it("shows its working notes in full, open and muted, in markdown", async () => {
    serve(() => json(conversation(standing())));
    const { container } = show([msg("w1", { content: "Ticket 3 finished.\nChecking its **PR** next.", note: true })]);
    await screen.findByRole("status", { name: "Where Allan is" });
    const note = container.querySelector("article.msg-working-note")!;
    expect(note.querySelector("details")).toBeNull();
    expect(note.textContent).toContain("working note");
    expect(note.querySelector(".msg-text.rich")?.textContent).toBe("Ticket 3 finished.\nChecking its **PR** next.");
  });

  it("folds a working note away under what its turn told you, one line until opened", async () => {
    serve(() => json(conversation(standing())));
    const { container } = show([
      msg("u1", { role: "user", content: "Morning how is everything going?", at: "2026-12-11T14:00:00Z" }),
      msg("p1", { content: "Morning! The export is merged.", delivery: "update", told: true, turn: "c:4", at: "2026-12-11T14:00:30Z" }),
      msg("w1", { content: "I've sent Kingsley a morning update.\nThe export is merged.", note: true, turn: "c:4", at: "2026-12-11T14:00:40Z" }),
    ]);
    await screen.findByRole("status", { name: "Where Allan is" });
    const said = [...container.querySelectorAll("article.msg")].map((m) => m.getAttribute("data-message-id"));
    expect(said).toEqual(["u1", "p1", "w1"]);
    const note = container.querySelector("article.msg-working-note")!;
    expect(note.textContent).toContain("working note");
    const fold = note.querySelector("details.msg-note-fold") as HTMLDetailsElement;
    expect(fold.querySelector("summary.msg-text")?.textContent).toBe("I've sent Kingsley a morning update.");
    expect(fold.querySelector(".rich")).toBeNull();
    fold.open = true;
    fireEvent(fold, new Event("toggle"));
    expect(fold.querySelector("summary")?.textContent).toBe("Show less");
    expect(fold.querySelector(".rich")?.textContent).toBe("I've sent Kingsley a morning update.\nThe export is merged.");
    expect(container.querySelector('article[data-message-id="p1"] details')).toBeNull();
  });

  it("folds the working note of a turn that told you twice under the last, leaving both open", async () => {
    serve(() => json(conversation(standing())));
    const { container } = show([
      msg("p1", { content: "The export is merged.", delivery: "update", told: true, turn: "c:4", at: "2026-12-11T14:00:30Z" }),
      msg("p2", { content: "Ticket 5 is green.", delivery: "update", told: true, turn: "c:4", at: "2026-12-11T14:00:35Z" }),
      msg("w1", { content: "Told them both.", note: true, turn: "c:4", at: "2026-12-11T14:00:40Z" }),
    ]);
    await screen.findByRole("status", { name: "Where Allan is" });
    const said = [...container.querySelectorAll("article.msg")].map((m) => m.getAttribute("data-message-id"));
    expect(said).toEqual(["p1", "p2", "w1"]);
    expect(container.querySelector('article[data-message-id="w1"] details.msg-note-fold')).not.toBeNull();
    expect(["p1", "p2"].map((id) => container.querySelector(`article[data-message-id="${id}"] .msg-text.rich`)?.textContent)).toEqual([
      "The export is merged.",
      "Ticket 5 is green.",
    ]);
    expect(container.querySelector('article[data-message-id="p1"] details, article[data-message-id="p2"] details')).toBeNull();
  });

  it("leaves open the working notes of turns that told you nothing", async () => {
    serve(() => json(conversation(standing())));
    const { container } = show([
      msg("w1", { content: "Checking ticket 3.", note: true, turn: "c:3", at: "2026-12-11T14:00:00Z" }),
      msg("p1", { content: "The export is merged.", delivery: "update", told: true, turn: "c:4", at: "2026-12-11T14:00:30Z" }),
      msg("w2", { content: "Told them the export is merged.", note: true, turn: "c:4", at: "2026-12-11T14:00:40Z" }),
      msg("p2", { content: "Ticket 5 is green.", delivery: "update", told: true, at: "2026-12-11T14:01:00Z" }),
      msg("w3", { content: "Watching ticket 5.", note: true, at: "2026-12-11T14:01:10Z" }),
    ]);
    await screen.findByRole("status", { name: "Where Allan is" });
    const folded = (id: string) => !!container.querySelector(`article[data-message-id="${id}"] details.msg-note-fold`);
    expect(["w1", "w2", "w3"].map(folded)).toEqual([false, true, false]);
    expect(container.querySelector('article[data-message-id="w1"] .msg-text.rich')?.textContent).toBe("Checking ticket 3.");
  });

  it("shows its reaction on your message, never as a message of its own", async () => {
    serve(() => json(conversation(standing())));
    const { container } = show([
      msg("u1", { role: "user", content: "ok thanks", at: "2026-12-11T14:00:00Z" }),
      msg("r1", { content: "👍", reactsTo: "u1", at: "2026-12-11T14:00:05Z" }),
      msg("r2", { content: "👍", reactsTo: "u1", at: "2026-12-11T14:00:06Z" }),
    ]);
    await screen.findByRole("status", { name: "Where Allan is" });
    expect([...container.querySelectorAll("[data-message-id]")].map((m) => m.getAttribute("data-message-id"))).toEqual(["u1"]);
    const on = screen.getByRole("group", { name: "Reactions" });
    expect(on.textContent).toBe("👍");
    expect(on.closest(".room-msg")?.querySelector("[data-message-id]")?.getAttribute("data-message-id")).toBe("u1");
  });

  it("shows a working note once, muted, when the hub keeps what streamed live", async () => {
    serve(() => json(conversation(standing())));
    const { container } = show(
      [msg("w1", { content: "Looking at the export.", note: true, at: "2026-12-11T14:01:00Z" })],
      [msg("m-live", { content: "Looking at the export.", at: "2026-12-11T14:01:00Z" })],
    );
    await screen.findByRole("status", { name: "Where Allan is" });
    const said = [...container.querySelectorAll("article.msg")];
    expect(said).toHaveLength(1);
    expect(said[0]!.className).toContain("msg-working-note");
  });

  it("leaves its working notes and notices out of what's new", async () => {
    serve(() => json(conversation(standing())));
    useReads.setState({ dms: { "dw/allan": { at: "2026-12-11T14:00:00Z", message: "u1" } }, loaded: true });
    const { container } = show([
      msg("u1", { role: "user", content: "keep the export moving", at: "2026-12-11T14:00:00Z" }),
      msg("n1", { content: "Ticket 3 finished.", delivery: "notice", notice: "turn_end", at: "2026-12-11T14:00:30Z" }),
      msg("n2", { content: "Back: I'm running again.", delivery: "notice", at: "2026-12-11T14:00:45Z" }),
      msg("w1", { content: "Looking at the export.", note: true, at: "2026-12-11T14:01:00Z" }),
      msg("p1", { content: "The export is merged.", delivery: "update", told: true, at: "2026-12-11T14:02:00Z" }),
    ]);
    await screen.findByRole("status", { name: "Where Allan is" });
    const divider = container.querySelector(".new-divider");
    expect(divider?.nextElementSibling?.querySelector("[data-message-id]")?.getAttribute("data-message-id")).toBe("p1");
  });

  it("places the New line without waiting on where it stands, unless a plain notice is unread", async () => {
    servePictures(() => json({})).mockImplementation(() => new Promise<Response>(() => {}));
    useReads.setState({ dms: { "dw/allan": { at: "2026-12-11T14:00:00Z", message: "u1" } }, loaded: true });
    const read = msg("u1", { role: "user", content: "keep the export moving", at: "2026-12-11T14:00:00Z" });
    const { container } = show([read, msg("a1", { content: "On it.", at: "2026-12-11T14:01:00Z" })]);
    expect(container.querySelector(".new-divider")?.nextElementSibling?.querySelector("[data-message-id]")?.getAttribute("data-message-id")).toBe("a1");
    cleanup();
    const waiting = show([read, msg("n1", { content: "Back: I'm running again.", delivery: "notice", at: "2026-12-11T14:00:30Z" }), msg("a1", { content: "On it.", at: "2026-12-11T14:01:00Z" })]);
    expect(waiting.container.querySelector(".new-divider")).toBeNull();
  });

  it("looks as it always has for a classic boss, or an agent that isn't one", async () => {
    for (const answer of [() => json({ runtime: "classic", conversations: [] }), () => json({ error: "no_boss" }, 404)]) {
      useBossStates.setState({}, true);
      const fetch = serve(answer);
      const { container } = show([msg("n1", { content: "Back: I'm running again.", delivery: "notice" })]);
      await waitFor(() => expect(fetch.mock.calls.some((call: unknown[]) => String(call[0]).endsWith("/api/desk/boss/allan/state"))).toBe(true));
      await act(async () => {});
      expect(container.querySelector(".dm-notice")).toBeNull();
      expect(container.querySelector("article.msg")?.textContent).toContain("Back: I'm running again.");
      expect(container.querySelector(".boss-banner")).toBeNull();
      cleanup();
    }
  });
});

describe("the working notes your setting hides", () => {
  const OPTIONS = ["needs_you_off", "stopped", "working_notes", "very_quiet"];
  const serveNotes = (notes: string, options = OPTIONS) =>
    servePictures((url) =>
      url.pathname.endsWith("/state")
        ? json(conversation(standing()))
        : url.pathname.endsWith("/updates")
          ? json({ settings: { working_notes: notes }, preset: null, options, nextRoundup: null, held: { roundup: 0, kept: 0, needsYou: 0 }, quietNow: false, store: "config" })
          : url.pathname.endsWith("/work")
            ? json({ runtime: "conversation", conversations: [] })
            : json({}),
    );
  const ROWS = [
    msg("u1", { role: "user", content: "Keep the export moving." }),
    msg("w1", { content: "Checked the queue.", note: true, weight: "routine" }),
    msg("n1", { content: "Ticket 3 finished.", delivery: "notice", notice: "turn_end", weight: "routine" }),
    msg("w2", { content: "Started ticket 4.", note: true, weight: "important" }),
    msg("n2", { content: "The push failed.", delivery: "notice", notice: "failed", weight: "important" }),
    msg("w3", { content: "A note from before notes were weighed.", note: true }),
    msg("p1", { content: "The export is merged.", delivery: "update", told: true, weight: "routine" }),
  ];
  const shownIds = (c: HTMLElement) => [...c.querySelectorAll("[data-message-id]")].map((m) => m.getAttribute("data-message-id"));
  const runs = (c: HTMLElement) => [...c.querySelectorAll(".dm-notes-hidden")].map((r) => r.textContent);
  const updatesRead = () => waitFor(() => expect(useBossUpdatesOf.getState()["dw/allan"]).toBeTruthy());

  beforeEach(() => useBossUpdatesOf.setState({}, true));

  it("hides the routine ones under Important only, in one quiet row for the run", async () => {
    serveNotes("important");
    const { container } = show(ROWS);
    await updatesRead();
    await waitFor(() => expect(shownIds(container)).toEqual(["u1", "w2", "n2", "w3", "p1"]));
    expect(runs(container)).toEqual(["2 working notes · Show them"]);
  });

  it("hides every weighed note and notice when they're off, never your words, its words to you, or what no hub weighed", async () => {
    serveNotes("off");
    const { container } = show(ROWS);
    await updatesRead();
    await waitFor(() => expect(shownIds(container)).toEqual(["u1", "w3", "p1"]));
    expect(runs(container)).toEqual(["4 working notes · Show them"]);
  });

  it("shows all of them with All, and on a hub that doesn't offer the choice", async () => {
    serveNotes("all");
    const all = show(ROWS);
    await updatesRead();
    await waitFor(() => expect(shownIds(all.container)).toEqual(ROWS.map((m) => m.id)));
    expect(runs(all.container)).toEqual([]);
    cleanup();
    useBossUpdatesOf.setState({}, true);
    serveNotes("off", []);
    const older = show(ROWS);
    await updatesRead();
    await screen.findByRole("status", { name: "Where Allan is" });
    expect(shownIds(older.container)).toEqual(ROWS.map((m) => m.id));
  });

  it("shows a hidden run where it was, in this view alone, never changing the setting", async () => {
    const fetch = serveNotes("off");
    const { container } = show(ROWS);
    await updatesRead();
    fireEvent.click(await screen.findByRole("button", { name: "Show them", description: "4 working notes" }));
    expect(shownIds(container)).toEqual(ROWS.map((m) => m.id));
    expect(runs(container)).toEqual([]);
    expect(fetch.mock.calls.some((call: unknown[]) => (call[1] as RequestInit | undefined)?.method === "PUT")).toBe(false);
  });

  it("counts each run apart, and says one note as one", async () => {
    serveNotes("important");
    const { container } = show([
      msg("w1", { content: "Checked the queue.", note: true, weight: "routine" }),
      msg("p1", { content: "The export is merged.", delivery: "update", told: true }),
      msg("w2", { content: "Checked again.", note: true, weight: "routine" }),
      msg("w3", { content: "And again.", note: true, weight: "routine" }),
    ]);
    await updatesRead();
    await waitFor(() => expect(runs(container)).toEqual(["1 working note · Show it", "2 working notes · Show them"]));
    expect(shownIds(container)).toEqual(["p1"]);
  });

  it("keeps an opened run open as its rows are kept under the hub's ids, more join it, and earlier rows load before it", () => {
    const hidden = (m: ChatMessage) => !!m.note;
    const yours = msg("c-1", { role: "user", content: "Go on.", clientId: "c-1" });
    const said = msg("m-2", { content: "On it.", told: true });
    const live = [msg("n0", { content: "Read the log.", note: true }), yours, msg("m-1", { content: "Checked the queue.", note: true }), said, msg("m-3", { content: "Started ticket 4.", note: true })];
    const before = notesAway(live, hidden, new Set());
    expect([...before.runs.values()].map((r) => r.count)).toEqual([1, 1, 1]);
    const opened = new Set([...before.runs.values()].flatMap((r) => r.opens));
    const kept = [
      msg("p0", { content: "Earlier." }),
      msg("h0", { content: "Read the log.", note: true }),
      { ...yours, id: "h1" },
      msg("h2", { content: "Checked the queue.", note: true }),
      msg("h3", { content: "Checked it again.", note: true }),
      { ...said, id: "h4" },
      msg("h5", { content: "Started ticket 4.", note: true }),
    ];
    expect([...notesAway(kept, hidden, opened).away]).toEqual([]);
    expect([...notesAway(kept, hidden, new Set(before.runs.get("m-1")!.opens)).away]).toEqual(["h0", "h5"]);
  });

  it("never hides a note your thread is on", async () => {
    serveNotes("off");
    const { container } = show([msg("w1", { content: "Checked the queue.", note: true, weight: "routine", startsThread: true }), msg("w2", { content: "Looked again.", note: true, weight: "routine" })]);
    await updatesRead();
    await waitFor(() => expect(runs(container)).toEqual(["1 working note · Show it"]));
    expect(shownIds(container)).toEqual(["w1"]);
  });

  it("still folds a note under what its turn told you, whatever the setting", async () => {
    serveNotes("off");
    const { container } = show([
      msg("p1", { content: "The export is merged.", delivery: "update", told: true, turn: "c:4" }),
      msg("w1", { content: "Told them the export is merged.", note: true, turn: "c:4", weight: "routine" }),
    ]);
    await updatesRead();
    await screen.findByRole("status", { name: "Where Allan is" });
    expect(container.querySelector('article[data-message-id="w1"] details.msg-note-fold')).not.toBeNull();
    expect(runs(container)).toEqual([]);
  });

  it("hides a note still being said when they're off, and shows it muted under Important only, until its weight is known", async () => {
    const live = msg("m-live", { content: "Looking at the export.", note: true, at: "2026-12-11T14:20:00Z" });
    serveNotes("off");
    const off = show([msg("u1", { role: "user", content: "How's the export?" })], [live]);
    await updatesRead();
    await waitFor(() => expect(runs(off.container)).toEqual(["1 working note · Show it"]));
    expect(shownIds(off.container)).toEqual(["u1"]);
    cleanup();
    useBossUpdatesOf.setState({}, true);
    serveNotes("important");
    const important = show([msg("u1", { role: "user", content: "How's the export?" })], [live]);
    await updatesRead();
    await screen.findByRole("status", { name: "Where Allan is" });
    expect(important.container.querySelector('article[data-message-id="m-live"]')?.className).toContain("msg-working-note");
    expect(runs(important.container)).toEqual([]);
  });

  it("never hides a note that carries a card, kept or still being said, and its card stays", async () => {
    const { spec, changes, nudged } = propose(parsePropose({ name: "Moss", dark: true, background: "#1E2A22", signal: "#5FA36B" }), NIGHT, []);
    useProposals.setState({ list: [{ spec, changes, nudged, hub: "dw", agent: "allan", at: "2026-12-11T14:01:00Z" }], loaded: true });
    const asked = msg("u1", { role: "user", content: "Make me a Desk theme in moss greens." });
    const proposed = { content: "", note: true, at: "2026-12-11T14:02:00Z" };
    const card = () => screen.findByRole("region", { name: "Theme proposal: Moss" });

    serveNotes("off");
    const kept = show([asked, msg("w9", { ...proposed, content: "Here is Moss.", weight: "important", steps: [{ tool: "theme.propose", ok: true, ms: 3 }] })]);
    await updatesRead();
    await card();
    expect(shownIds(kept.container)).toEqual(["u1", "w9"]);
    expect(runs(kept.container)).toEqual([]);
    cleanup();

    useBossUpdatesOf.setState({}, true);
    serveNotes("off");
    const live = show([asked], [msg("m-live", { ...proposed, tools: [{ name: "theme.propose: Moss", done: true }] })]);
    await updatesRead();
    await card();
    expect(shownIds(live.container)).toEqual(["u1", "m-live"]);
    cleanup();

    useBossUpdatesOf.setState({}, true);
    serveNotes("important");
    const form = show([asked, msg("f1", { ...proposed, content: "Which greens?\n\n```wf-form\n{}\n```", weight: "routine" })]);
    await updatesRead();
    await screen.findByRole("status", { name: "Where Allan is" });
    expect(shownIds(form.container)).toEqual(["u1", "f1"]);
  });

  it("applies in the narrow sidebar as in the DM", async () => {
    serveNotes("important");
    seed(ROWS);
    useChat.setState({ activeAgent: null });
    const { container } = render(<DirectMessage agent="dw/allan" />);
    await updatesRead();
    await waitFor(() => expect(runs(container)).toEqual(["2 working notes · Show them"]));
  });

  it("applies in a thread of its DM", async () => {
    serveNotes("important");
    useBossStates.setState({ "dw/allan": conversation(standing()) });
    useChat.setState({
      hubs: [HUB],
      roster: [{ hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false }],
      histories: {
        "dw/allan": { state: "ready", messages: [msg("k4", { role: "user", content: "Fix the flaky test." })], more: false, earlier: "idle", loadedAt: null },
        [threadKey("dw/allan", "k4")]: {
          state: "ready",
          messages: [
            msg("t1", { content: "Read the test log.", note: true, weight: "routine" }),
            msg("t2", { content: "Started a session on it.", note: true, weight: "important" }),
          ],
          more: false,
          earlier: "idle",
          loadedAt: null,
        },
      },
      watchDm: () => undefined,
      release: () => undefined,
    });
    const { container } = render(<DmThreadPanel agent={{ hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false }} hub={HUB} parent="k4" />);
    await updatesRead();
    await waitFor(() => expect(runs(container)).toEqual(["1 working note · Show it"]));
    expect(shownIds(container)).toEqual(["k4", "t2"]);
  });
});

describe("keeping it read", () => {
  const hook = (shown = true) => renderHook(({ shown, again }) => useBossState("dw/allan", HUB, "allan", shown, again), { initialProps: { shown, again: 0 } });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  });

  it("reads it on opening, as it changes, and every so often while it shows, and stops when it goes", async () => {
    vi.useFakeTimers();
    const fetch = serve(() => json(conversation(standing())));
    const { rerender, unmount } = hook();
    await act(async () => {});
    expect(reads(fetch)).toBe(1);
    rerender({ shown: true, again: 1 });
    await act(async () => {});
    expect(reads(fetch)).toBe(2);
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS));
    expect(reads(fetch)).toBe(3);
    unmount();
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS * 3));
    expect(reads(fetch)).toBe(3);
  });

  it("reads nothing more while the DM is out of sight or Desk is hidden, and reads it as Desk comes back", async () => {
    vi.useFakeTimers();
    const fetch = serve(() => json(conversation(standing())));
    const { rerender } = hook();
    await act(async () => {});
    rerender({ shown: false, again: 0 });
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS * 2));
    expect(reads(fetch)).toBe(1);
    rerender({ shown: true, again: 0 });
    await act(async () => {});
    expect(reads(fetch)).toBe(2);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS * 2));
    expect(reads(fetch)).toBe(2);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(reads(fetch)).toBe(3);
  });

  it("keeps one timer however many views show it", async () => {
    vi.useFakeTimers();
    const fetch = serve(() => json(conversation(standing())));
    const one = hook();
    const two = hook();
    await act(async () => {});
    expect(reads(fetch)).toBe(2);
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS));
    expect(reads(fetch)).toBe(3);
    one.unmount();
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS));
    expect(reads(fetch)).toBe(4);
    two.unmount();
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS));
    expect(reads(fetch)).toBe(4);
  });

  it("reads a classic boss once, and never again on a timer", async () => {
    vi.useFakeTimers();
    const fetch = serve(() => json({ runtime: "classic", conversations: [] }));
    const { rerender } = hook();
    await act(async () => {});
    rerender({ shown: true, again: 1 });
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS * 2));
    expect(reads(fetch)).toBe(1);
  });

  it("keeps the latest read when an earlier one answers after it", async () => {
    const answers: ((r: Response) => void)[] = [];
    servePictures(() => json({})).mockImplementation(() => new Promise<Response>((resolve) => answers.push(resolve)));
    const first = readBossState("dw/allan", HUB, "allan");
    const second = readBossState("dw/allan", HUB, "allan");
    answers[1]!(json(conversation(standing({ said: "Waiting on 1 watch." }))));
    await second;
    answers[0]!(json(conversation(paused("stop", "Paused: you stopped me."))));
    await first;
    expect(shownStanding(useBossStates.getState()["dw/allan"])?.said).toBe("Waiting on 1 watch.");
  });
});

describe("keeping its work list read", () => {
  const listed = (title: string): BossWork => ({
    runtime: "conversation",
    conversations: [
      {
        scope: "main",
        work: [{ kind: "task", title, detail: "", state: "open", holder: { kind: "boss" }, ticket: null, pr: null, waitsOn: null, dueAt: null, evidence: null, children: [] }],
        moreWork: 0,
        watches: [],
      },
    ],
  });
  const hook = (shown = true) => renderHook(({ shown }) => useBossWork("dw/allan", HUB, "allan", shown), { initialProps: { shown } });
  const listReads = (fetch: ReturnType<typeof servePictures>) => fetch.mock.calls.filter((call: unknown[]) => String(call[0]).endsWith("/api/desk/boss/allan/work")).length;
  const serveBoth = (state: () => BossState, work: () => BossWork = () => listed("Ship it")) =>
    servePictures((url) => (url.pathname.endsWith("/state") ? json(state()) : url.pathname.endsWith("/work") ? json(work()) : json({})));

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  });

  it("reads it once however many views show it, again as its state moves, and every so often, until the last view goes", async () => {
    vi.useFakeTimers();
    let open = 1;
    const fetch = serveBoth(() => conversation(standing({ openWork: open })));
    const one = hook();
    const two = hook();
    await act(async () => {});
    expect(listReads(fetch)).toBe(1);
    expect(one.result.current.work?.conversations[0]?.work[0]?.title).toBe("Ship it");
    open = 2;
    await act(async () => void readBossState("dw/allan", HUB, "allan"));
    expect(listReads(fetch)).toBe(2);
    await act(async () => void readBossState("dw/allan", HUB, "allan"));
    expect(listReads(fetch)).toBe(2);
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS));
    expect(listReads(fetch)).toBe(3);
    one.unmount();
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS));
    expect(listReads(fetch)).toBe(4);
    two.unmount();
    open = 3;
    await act(async () => void readBossState("dw/allan", HUB, "allan"));
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS * 3));
    expect(listReads(fetch)).toBe(4);
  });

  it("reads nothing while out of sight or while Desk is hidden, and nothing of a classic boss", async () => {
    vi.useFakeTimers();
    const fetch = serveBoth(() => conversation(standing()));
    const { rerender } = hook(false);
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS * 2));
    expect(listReads(fetch)).toBe(0);
    rerender({ shown: true });
    await act(async () => {});
    expect(listReads(fetch)).toBe(1);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS * 2));
    expect(listReads(fetch)).toBe(1);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(listReads(fetch)).toBe(2);
    cleanup();
    useBossStates.setState({}, true);
    const classic = serveBoth(() => ({ runtime: "classic", conversations: [] }));
    const { result } = hook();
    await act(async () => void vi.advanceTimersByTime(BOSS_STATE_EVERY_MS * 2));
    expect(listReads(classic)).toBe(0);
    expect(result.current.work).toBeUndefined();
  });

  it("keeps the latest read when an earlier one answers after it, and what it knew when a read says the same", async () => {
    const answers: ((r: Response) => void)[] = [];
    servePictures(() => json({})).mockImplementation(() => new Promise<Response>((resolve) => answers.push(resolve)));
    const first = readBossWork("dw/allan", HUB, "allan");
    const second = readBossWork("dw/allan", HUB, "allan");
    answers[1]!(json(listed("Latest")));
    await second;
    answers[0]!(json(listed("Earlier")));
    await first;
    const known = useBossWorks.getState()["dw/allan"];
    expect(known?.conversations[0]?.work[0]?.title).toBe("Latest");
    const third = readBossWork("dw/allan", HUB, "allan");
    answers[2]!(json(listed("Latest")));
    await third;
    expect(useBossWorks.getState()["dw/allan"]).toBe(known);
  });
});

describe("telling you of what it posts", () => {
  const delivered = (kind: Delivered["kind"]): Delivered => ({ agentId: "allan", channel: "desk", sessionId: "s", messageId: "p1", kind, place: { kind: "dm" }, spoken: false });

  it("tells you of a boss's own words to you as a message, never a quiet update", () => {
    expect(dmNotice(HUB, delivered("update"), { id: "p1", from: "agent", text: "The export is merged.", mark: { delivery: "update", told: true } }, "Allan")).toEqual({
      place: { kind: "dm", hub: "dw", agent: "allan" },
      urgency: "forYou",
      quiet: false,
      id: "dm:dw/allan/p1",
      from: "Allan",
      title: "Allan · Message",
      body: "The export is merged.",
      message: { id: "p1" },
    });
  });

  it("keeps any other update quiet, as an update", () => {
    for (const said of [{ id: "p1", from: "agent", text: "Roundup", mark: { delivery: "update" as const } }, { id: "p1", from: "agent", text: "Roundup" }, undefined])
      expect(dmNotice(HUB, delivered("update"), said, "Allan")).toMatchObject({ quiet: true, title: "Allan · Update" });
  });

  it("notifies as your update settings weighed it, and as before when the hub doesn't say", () => {
    const word = (mark: Record<string, unknown>) => ({ id: "p1", from: "agent" as const, text: "The export is merged.", mark: { delivery: "update" as const, ...mark } });
    const inGroup: Delivered = { ...delivered("update"), channel: "desk:boss:9f2cab" };
    for (const d of [delivered("update"), inGroup]) expect(deliveryNotice(HUB, d, word({ told: true, notify: false, said: "finished" }), "Allan")).toBeNull();
    expect(deliveryNotice(HUB, delivered("notice"), word({ delivery: "notice", notify: false, said: "stopped" }), "Allan")).toBeNull();
    expect(deliveryNotice(HUB, delivered("update"), word({ told: true, notify: true, said: "roundup" }), "Allan")).toMatchObject({ urgency: "forYou", quiet: false });
    const stopped = word({ delivery: "notice", notify: true, said: "stopped" });
    expect(deliveryNotice(HUB, delivered("notice"), stopped, "Allan")).toMatchObject({ urgency: "forYou", quiet: false, title: "Allan · Message" });
    expect(deliveryNotice(HUB, inGroup, stopped, "Allan")).toMatchObject({ urgency: "forYou", quiet: false });
    expect(deliveryNotice(HUB, delivered("update"), word({ told: true }), "Allan")).toEqual(dmNotice(HUB, delivered("update"), word({ told: true }), "Allan"));
    expect(deliveryNotice(HUB, delivered("notice"), word({ delivery: "notice" }), "Allan")).toMatchObject({ urgency: "new" });
  });

  it("tells you of a group's boss's own words to you in its conversation, as in its DM, and of nothing else there", () => {
    const inGroup = (kind: Delivered["kind"]): Delivered => ({ ...delivered(kind), channel: "desk:boss:9f2cab" });
    const told = { id: "p1", from: "agent" as const, text: "acme-web is merged.", mark: { delivery: "update" as const, told: true } };
    expect(deliveryNotice(HUB, inGroup("update"), told, "Allan")).toEqual({ ...dmNotice(HUB, delivered("update"), told, "Allan"), message: undefined });
    expect(deliveryNotice(HUB, inGroup("update"), told, "Allan")).toMatchObject({ urgency: "forYou", quiet: false, title: "Allan · Message" });
    const conversation = bossKey(`${HUB.id}/${delivered("update").agentId}`, { group: "acme", scope: "9f2cab" });
    useChat.setState({ conversations: { [conversation]: emptyConversation() } });
    expect(deliveryNotice(HUB, inGroup("update"), told, "Allan")?.message).toEqual({ id: delivered("update").messageId, conversation });
    useChat.setState({ conversations: {} });
    const untold = [
      { id: "p1", from: "agent" as const, text: "Ticket 3 finished", mark: { delivery: "notice" as const } },
      { id: "p1", from: "agent" as const, text: "Looking at the PR first." },
      { id: "p1", from: "agent" as const, text: "Roundup", mark: { delivery: "update" as const } },
      undefined,
    ];
    for (const said of untold) for (const kind of ["update", "notice"] as const) expect(deliveryNotice(HUB, inGroup(kind), said, "Allan")).toBeNull();
    expect(deliveryNotice(HUB, { ...delivered("update"), channel: "desk:room-1" }, told, "Allan")).toBeNull();
  });

  it("tells you of a boss's own words to you in a thread of its DM, as in the DM, and of nothing else there", () => {
    const inThread = (kind: Delivered["kind"]): Delivered => ({ ...delivered(kind), channel: "desk:thread:k4" });
    const told = { id: "p1", from: "agent" as const, text: "Two tickets left.", mark: { delivery: "update" as const, told: true } };
    expect(deliveryNotice(HUB, inThread("update"), told, "Allan")).toEqual({ ...dmNotice(HUB, delivered("update"), told, "Allan"), message: { id: "p1", thread: "k4" } });
    const reaction = { id: "r1", from: "agent" as const, text: "👍", mark: { reacts_to: "u1" } };
    expect(deliveryNotice(HUB, inThread("update"), reaction, "Allan")).toBeNull();
    expect(deliveryNotice(HUB, { ...delivered("update"), channel: "desk:thread:" }, told, "Allan")).toBeNull();
  });

  it("tells you of a card a group's boss puts before you in its conversation, as a question in its DM", () => {
    const inGroup: Delivered = { ...delivered("question"), channel: "desk:boss:9f2cab" };
    const card = {
      id: "p1",
      from: "agent" as const,
      text: "Suggested: Tell acme-api: Rebase on main.",
      mark: { delivery: "question" as const },
      desk: { suggestions: [{ id: "01KC2M7Q4ZJ8V3N5T6W9X0Y1AB", text: "Tell acme-api: Rebase on main.", state: "open" as const }] },
    };
    expect(deliveryNotice(HUB, inGroup, card, "Allan")).toEqual({ ...dmNotice(HUB, delivered("question"), card, "Allan"), message: undefined });
    expect(deliveryNotice(HUB, inGroup, { ...card, desk: {} }, "Allan")).toBeNull();
  });

  it("tells you of all your DM is given, as ever", () => {
    for (const said of [{ id: "p1", from: "agent" as const, text: "Roundup" }, undefined])
      for (const kind of ["update", "notice", "reminder"] as const) expect(deliveryNotice(HUB, delivered(kind), said, "Allan")).toEqual(dmNotice(HUB, delivered(kind), said, "Allan"));
  });

  it("tells you of no reaction a boss puts on your message in your DM", () => {
    const reaction = { id: "r1", from: "agent" as const, text: "👍", mark: { reacts_to: "u1" } };
    for (const kind of ["update", "reminder"] as const) expect(deliveryNotice(HUB, delivered(kind), reaction, "Allan")).toBeNull();
  });
});

describe("a group's boss conversation on another hub", () => {
  const KEY = bossKey("dw/allan", { group: "g-acme", scope: "9f2cab" });
  const work: BossWork = {
    runtime: "conversation",
    conversations: [
      {
        scope: "9f2cab",
        work: [{ kind: "task", title: "Ship acme-web", detail: "", state: "open", holder: { kind: "boss" }, ticket: null, pr: null, waitsOn: null, dueAt: null, evidence: null, children: [] }],
        moreWork: 0,
        watches: [],
      },
    ],
  };
  const asked = (fetch: ReturnType<typeof servePictures>) =>
    fetch.mock.calls.map((call: unknown[]) => new URL(String(call[0]))).filter((u) => u.pathname.startsWith("/api/desk/boss/")).map((u) => `${u.pathname}${u.search}`);

  const showGroup = (features: string[] = [], messages: ChatMessage[] = []) => {
    useSettings.setState({ groups: [{ id: "g-acme", name: "Acme", collapsed: false, items: [] }], ungrouped: { collapsed: false, items: [] } } as never);
    useChat.setState({
      hubs: [HUB],
      roster: [{ hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false }],
      activeAgent: KEY,
      // As the hub offers it: none of what the DM alone has.
      conversations: { [KEY]: { ...emptyConversation(), connected: true, features: new Set([FEATURES.stream, FEATURES.clientIds, ...features]), messages: [] } },
      histories: { [KEY]: { state: "ready", messages, more: false, earlier: "idle", loadedAt: "2026-12-11T14:10:00Z" } satisfies History },
    });
    return render(<Rooms />);
  };

  it("is the boss over that group alone: its banner, its Resume and its work list, without the DM's tabs", async () => {
    let now = conversation(paused("stop", "Paused: you stopped me."), standing({ scope: "9f2cab" }));
    now = { ...now, conversations: [{ ...now.conversations[0]!, scope: "9f2cab", openWork: 1 }] };
    const fetch = servePictures((url) =>
      url.pathname.endsWith("/state")
        ? json(now)
        : url.pathname.endsWith("/work")
          ? json(work)
          : url.pathname.endsWith("/resume")
            ? ((now = conversation(standing({ scope: "9f2cab", said: "Waiting on you." }))), json({ resumed: [{ scope: "9f2cab", why: "stop" }] }))
            : json({}),
    );
    showGroup();
    const room = await screen.findByRole("main", { name: "Allan, boss of Acme" });
    expect(room.querySelector(".room-head .chip-group")?.textContent).toBe("Acme");
    expect(room.textContent).toContain("Boss of Acme · on Driftwerk");
    expect(screen.queryByRole("tablist")).toBeNull();
    expect((await screen.findByText("Allan’s work here · 1 open")).closest("details")).toBeTruthy();
    expect(await screen.findByText("Ship acme-web")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    expect((await screen.findByRole("status", { name: "Where Allan is" })).textContent).toBe("Waiting on you.");
    expect(new Set(asked(fetch))).toEqual(
      new Set([
        "/api/desk/boss/allan/state?scope=9f2cab",
        "/api/desk/boss/allan/work?scope=9f2cab",
        "/api/desk/boss/allan/updates?scope=9f2cab",
        "/api/desk/boss/allan/resume?scope=9f2cab",
      ]),
    );
  });

  it("offers no thread, though its hub keeps threads on the DM", async () => {
    servePictures((url) =>
      url.pathname.endsWith("/state") ? json(conversation(standing({ scope: "9f2cab" }))) : url.pathname.endsWith("/work") ? json(work) : json({}),
    );
    showGroup([FEATURES.dmThreads, FEATURES.threadStarts], [
      msg("k1", { role: "user", content: "What's left on the release?" }),
      msg("k2", { role: "user", content: "And the docs?", startsThread: true }),
    ]);
    await screen.findByText("And the docs?");
    expect(screen.queryByRole("button", { name: "Reply in thread" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open thread" })).toBeNull();
    fireEvent.click(screen.getByText("And the docs?"));
    expect(useUi.getState().dmThreads[KEY]).toBeUndefined();
  });

  it("shows nothing of a boss while its hub doesn't serve the group's conversation", async () => {
    servePictures(() => new Response("", { status: 404 }));
    showGroup();
    await screen.findByRole("main", { name: "Allan, boss of Acme" });
    await waitFor(() => expect(useBossStates.getState()[KEY]).toBeNull());
    expect(screen.queryByRole("status", { name: "Where Allan is" })).toBeNull();
    expect(screen.queryByText(/work here/)).toBeNull();
  });
});

describe("a boss's turn answering you in a thread", () => {
  const ALLAN = { hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };
  const FEATURED = new Set([FEATURES.stream, FEATURES.clientIds, FEATURES.dmThreads, FEATURES.threadStarts]);
  const ASKED = msg("k4", { role: "user", content: "Fix the flaky test.", startsThread: true });

  /** Allan's DM as its own turn left it after `frames`, answering in `thread`
   *  when its beats name one, a working note said on the way. */
  const running = (thread?: string): ConversationState =>
    [
      { type: "turn_alive", since: "2026-12-18T09:00:00Z", ...(thread ? { thread } : {}) },
      { type: "stream_start" },
      { type: "stream_delta", content: "Reading the test log." },
      { type: "stream_end" },
      { type: "turn_alive", since: "2026-12-18T09:00:00Z", ...(thread ? { thread } : {}) },
    ].reduce<ConversationState>((s, frame) => reduce(s, frame), { ...emptyConversation(), connected: true, endsOwn: true, features: FEATURED });

  const seedTurn = (dm: ConversationState, over: Partial<ReturnType<typeof useChat.getState>> = {}) => {
    serve(() => json(conversation(standing({ doing: "running", said: "Working." }))));
    useBossStates.setState({ "dw/allan": conversation(standing({ doing: "running" })) });
    useUi.setState({ dmThreads: {} });
    useChat.setState({
      hubs: [HUB],
      roster: [ALLAN],
      activeAgent: "dw/allan",
      conversations: { "dw/allan": dm },
      histories: { "dw/allan": { state: "ready", messages: [ASKED], more: false, earlier: "idle", loadedAt: null } },
      starting: {},
      queues: {},
      watchDm: () => undefined,
      release: () => undefined,
      ...over,
    });
  };

  it("keeps the thread its beats name while it runs, and forgets it as it ends", () => {
    const s = running("k4");
    expect(s.ownThread).toBe("k4");
    expect(answeringIn(s)).toBe("k4");
    expect(ownNotes(s).map((m) => m.content)).toEqual(["Reading the test log."]);
    const back = reduce(s, { type: "turn_alive", since: "2026-12-18T09:00:00Z" });
    expect(answeringIn(back)).toBeUndefined();
    expect(answeringIn(reduce(s, { type: "turn_end", id: "R1" }))).toBeUndefined();
    expect(answeringIn(running())).toBeUndefined();
    const classic = reduce({ ...emptyConversation(), connected: true, features: FEATURED }, { type: "turn_alive", thread: "k4" });
    expect(classic.ownThread).toBeUndefined();
  });

  it("shows working in the thread, with Stop on the DM, and only a pointer in the DM", async () => {
    seedTurn(running("k4"));
    const cancel = vi.fn();
    useChat.setState({ cancel });
    const { container } = render(<Rooms />);
    expect(await screen.findByRole("button", { name: "Allan is working in a thread" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Allan’s activity" }).textContent).toContain("Allan is answering in a thread");
    expect(container.textContent).not.toContain("Reading the test log.");
    expect(screen.queryByRole("button", { name: /^Stop/ })).toBeNull();
    cleanup();
    render(<DmThreadPanel agent={ALLAN} hub={HUB} parent="k4" />);
    const line = await screen.findByRole("group", { name: "Allan’s activity" });
    expect(screen.getByText("Reading the test log.")).toBeTruthy();
    fireEvent.click(within(line).getByRole("button", { name: "Stop Allan" }));
    expect(cancel).toHaveBeenCalledWith("dw/allan");
  });

  it("opens the thread from the pointer in the Threads view", async () => {
    seedTurn(running("k4"));
    render(<Rooms />);
    fireEvent.click(await screen.findByRole("button", { name: "Allan is working in a thread" }));
    expect(useThreads.getState().selected).toMatchObject({ kind: "dm", hub: "dw", agent: "allan", parent: "k4" });
    expect(useUi.getState().dmThreads["dw/allan"]).toBeUndefined();
  });

  it("opens it over the agent's chat from the narrow side panel", async () => {
    seedTurn(running("k4"), { activeAgent: null });
    render(<DirectMessage agent="dw/allan" />);
    fireEvent.click(await screen.findByRole("button", { name: "Allan is working in a thread" }));
    expect(useThreads.getState().selected).toMatchObject({ parent: "k4" });
    expect(useChat.getState().activeAgent).toBe("dw/allan");
  });

  describe("on a hub whose threads are helpers", () => {
    const helping = () => {
      const dm = running("k4");
      return { ...dm, features: new Set([...(dm.features ?? []), FEATURES.threadsAreHelpers]) };
    };

    it("opens the thread from the pointer in the Threads view", async () => {
      seedTurn(helping());
      render(<Rooms />);
      fireEvent.click(await screen.findByRole("button", { name: "Allan is working in a thread" }));
      expect(useThreads.getState()).toMatchObject({ selected: { kind: "dm", hub: "dw", agent: "allan", parent: "k4" } });
      expect(useUi.getState().dmThreads["dw/allan"]).toBeUndefined();
    });

    it("opens it in the Threads view from the narrow side panel, over the agent's chat", async () => {
      seedTurn(helping(), { activeAgent: null });
      render(<DirectMessage agent="dw/allan" />);
      fireEvent.click(await screen.findByRole("button", { name: "Allan is working in a thread" }));
      expect(useThreads.getState()).toMatchObject({ selected: { kind: "dm", hub: "dw", agent: "allan", parent: "k4" } });
      expect(useChat.getState().activeAgent).toBe("dw/allan");
    });

    it("opens it beside the DM in Rooms in a grid's own window, which has no Threads view", async () => {
      seedTurn(helping(), { activeAgent: null });
      useDesk.setState({ detached: true });
      render(<DirectMessage agent="dw/allan" />);
      fireEvent.click(await screen.findByRole("button", { name: "Allan is working in a thread" }));
      expect(useUi.getState().dmThreads["dw/allan"]).toBe("k4");
      expect(useChat.getState().activeAgent).toBe("dw/allan");
      expect(useThreads.getState().selected).toBeNull();
    });
  });

  it("works in the DM as before when it answers there", async () => {
    seedTurn(running());
    render(<Rooms />);
    const line = await screen.findByRole("group", { name: "Allan’s activity" });
    expect(within(line).getByRole("button", { name: "Stop Allan" })).toBeTruthy();
    expect(screen.getByText("Reading the test log.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allan is working in a thread" })).toBeNull();
  });

  it("sends what you write in the DM at once, for its turn to take in, whichever it answers in", async () => {
    for (const thread of ["k4", undefined]) {
      const send = vi.fn(() => true);
      const enqueue = vi.fn();
      seedTurn(running(thread), { send, enqueue });
      render(<Rooms />);
      const box = await screen.findByPlaceholderText("Message Allan");
      fireEvent.change(box, { target: { value: "Also check main." } });
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
      fireEvent.keyDown(box, { key: "Enter" });
      expect(send).toHaveBeenCalledWith("dw/allan", "Also check main.");
      expect(enqueue).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("works on, where it answers, through the end of the turn of what you sent it meanwhile", () => {
    const s = running("k4");
    const sent = { ...s, messages: [...s.messages, msg("k5", { role: "user", content: "Also check main." })] };
    const taken = reduce(sent, { type: "turn_end", turn_ref: "r5" });
    expect(taken.working).toBe(s.working);
    expect(answeringIn(taken)).toBe("k4");
  });

  it("queues a command you write in the DM while it answers in a thread, and has no Stop there", async () => {
    const send = vi.fn(() => true);
    const enqueue = vi.fn();
    seedTurn(running("k4"), { send, enqueue });
    render(<Rooms />);
    const box = await screen.findByPlaceholderText("Message Allan");
    fireEvent.change(box, { target: { value: "/compact" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(enqueue).toHaveBeenCalledWith("dw/allan", "/compact");
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Stop/ })).toBeNull();
  });

  it("queues what you write while it works only behind a queue, for a command, or files an agent that isn't a boss can't take mid-turn", () => {
    const base = { busy: true, waiting: false, followsUp: true, command: false, files: false };
    expect(waitsInQueue(base)).toBe(false);
    expect(waitsInQueue({ ...base, followsUp: false })).toBe(false);
    expect(waitsInQueue({ ...base, command: true })).toBe(true);
    expect(waitsInQueue({ ...base, busy: false, waiting: true })).toBe(true);
    expect(waitsInQueue({ ...base, files: true })).toBe(false);
    expect(waitsInQueue({ ...base, followsUp: false, files: true })).toBe(true);
    expect(waitsInQueue({ ...base, busy: false, followsUp: false, files: true })).toBe(false);
  });
});

describe("a turn's notice whose whole reply is kept beside it", () => {
  const session = "5f0c2a8e-31b4-4c8e-9d61-0a7b6c2e9f10";
  const text = `“Atlas” (session ${session.toUpperCase()}) finished its turn.\nIt works in folder ~/dev/web.\nFixed the session cookie expiry.\nWhole reply: 18,420 characters — crew.read {"digest_id":"d1"}.`;
  const notice: ChatMessage = { id: "n1", role: "assistant", content: text, at: "2026-12-24T14:02:00Z", status: "complete", tools: [], delivery: "notice", notice: "turn_end" };

  it("names the session whose reply it is", () => {
    expect(wholeReplyOf(text)).toBe(session);
    expect(wholeReplyOf(`“Atlas” (session ${session}) finished its turn.\nIts reply:\nMerged.`)).toBeNull();
    expect(wholeReplyOf("Whole reply: 120 characters.")).toBeNull();
  });

  it("opens the session from Whole reply, when the session is here", () => {
    const open = vi.fn();
    useDesk.setState({ sessions: { [session]: { id: session, name: "Atlas", cwd: "/w" } as never }, open });
    render(<NoticeRow message={notice} />);
    fireEvent.click(screen.getByRole("button", { name: "Whole reply ›" }));
    expect(open).toHaveBeenCalledWith(session);
  });

  it("offers no link to a session that isn't here", () => {
    useDesk.setState({ sessions: {} });
    render(<NoticeRow message={notice} />);
    expect(screen.queryByRole("button", { name: "Whole reply ›" })).toBeNull();
  });
});
