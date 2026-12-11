import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyConversation } from "../chat/conversation";
import { useChat, type History } from "../chat/store";
import { FEATURES, type ChatMessage, type HubAccount } from "../chat/types";
import { bossOf } from "../hub/client";
import { useDesk } from "../hub/store";
import type { BossStanding, BossState } from "../hub/types";
import { servePictures } from "../pictures/testing";
import { useReads } from "../unread/reads";
import { resumable, shownStanding, useBossStates } from "./bossState";
import { Rooms } from "./Rooms";

vi.mock("@workforce/rich", () => ({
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

/** The hub's answers: its banner's state, its resume, and `{}` for the rest. */
const serve = (state: () => Response, resumed: () => Response = () => json({ resumed: [] })) =>
  servePictures((url) => (url.pathname.endsWith("/state") ? state() : url.pathname.endsWith("/resume") ? resumed() : json({})));

const posts = (fetch: ReturnType<typeof servePictures>) =>
  fetch.mock.calls.filter((call: unknown[]) => (call[1] as RequestInit | undefined)?.method === "POST").map((call: unknown[]) => new URL(String(call[0])).pathname);

const show = (messages: ChatMessage[], live: ChatMessage[] = []) => {
  useChat.setState({
    hubs: [HUB],
    roster: [{ hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false }],
    activeAgent: "dw/allan",
    conversations: { "dw/allan": { ...emptyConversation(), connected: true, features: new Set([FEATURES.stream, FEATURES.clientIds]), messages: live } },
    histories: { "dw/allan": { state: "ready", messages, more: false, earlier: "idle", loadedAt: "2026-12-11T14:10:00Z" } satisfies History },
  });
  return render(<Rooms />);
};

beforeEach(() => {
  useDesk.setState({ activeRoom: null, hub: null });
  useBossStates.setState({}, true);
  useReads.setState({ local: {}, dms: {}, loaded: false });
});
afterEach(() => {
  cleanup();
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

  it("is resumed only from your Stop or failing turns", () => {
    expect(resumable(paused("stop", ""))).toBe(true);
    expect(resumable(paused("failing", ""))).toBe(true);
    for (const why of ["global_stop", "config", "plan", "limit", "budget", "runaway"]) expect(resumable(paused(why, ""))).toBe(false);
    expect(resumable(standing({ doing: "running" }))).toBe(false);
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
      () => json({ resumed: [{ scope: "main", why: "stop" }] }),
    );
    expect(await bossOf(HUB, "allan").state()).toEqual({ agent: "allan", ...state });
    expect(await bossOf(HUB, "allan").resume()).toEqual(["stop"]);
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

  it("shows the hub's notices as compact rows, opening to the rest", async () => {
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
    expect(rows[1]!.querySelector(".dm-notice-more")?.textContent).toBe("Raise the limit or say 'go on'.");
    expect(container.querySelector("article.msg")).toBeNull();
  });

  it("shows its working notes muted, one line until opened", async () => {
    serve(() => json(conversation(standing())));
    const { container } = show([msg("w1", { content: "Ticket 3 finished.\nChecking its PR next.", note: true })]);
    await screen.findByRole("status", { name: "Where Allan is" });
    const note = container.querySelector("article.msg-working-note")!;
    expect(note.textContent).toContain("working note");
    const fold = note.querySelector("details.msg-note-fold") as HTMLDetailsElement;
    expect(fold.querySelector("summary")?.textContent).toBe("Ticket 3 finished.");
    expect(fold.querySelector(".rich")).toBeNull();
    fold.open = true;
    fireEvent(fold, new Event("toggle"));
    expect(fold.querySelector("summary")?.textContent).toBe("Show less");
    expect(fold.querySelector(".rich")?.textContent).toBe("Ticket 3 finished.\nChecking its PR next.");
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

  it("leaves its working notes out of what's new", async () => {
    serve(() => json(conversation(standing())));
    useReads.setState({ dms: { "dw/allan": { at: "2026-12-11T14:00:00Z", message: "u1" } }, loaded: true });
    const { container } = show([
      msg("u1", { role: "user", content: "keep the export moving", at: "2026-12-11T14:00:00Z" }),
      msg("w1", { content: "Looking at the export.", note: true, at: "2026-12-11T14:01:00Z" }),
      msg("p1", { content: "The export is merged.", delivery: "update", at: "2026-12-11T14:02:00Z" }),
    ]);
    await screen.findByRole("status", { name: "Where Allan is" });
    const divider = container.querySelector(".new-divider");
    expect(divider?.nextElementSibling?.querySelector("[data-message-id]")?.getAttribute("data-message-id")).toBe("p1");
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
