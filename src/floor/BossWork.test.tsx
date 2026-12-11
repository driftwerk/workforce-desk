import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import type { Agent } from "../chat/types";
import { useDesk } from "../hub/store";
import type { BossStanding, BossWatch, BossWork, BossWorkItem, Session } from "../hub/types";
import { useOverview } from "../overview/store";
import { servePictures } from "../pictures/testing";
import { useBossStates, useBossWorks } from "../rooms/bossState";
import { heldIn, watchWords } from "./BossWork";
import { OverseerCard } from "./OverseerCard";
import { dayClock } from "./time";
import { Tile } from "./SessionTile";

vi.mock("@workforce/rich", () => ({
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
  RichMarkdown: ({ text }: { text: string }) => text,
}));

const HELD = "6f1c2d8e-0b4a-4c1e-9a7d-3e5f60718293";

const item = (title: string, over: Partial<BossWorkItem> = {}): BossWorkItem => ({
  kind: "task",
  title,
  detail: "",
  state: "open",
  holder: { kind: "boss" },
  ticket: null,
  pr: null,
  waitsOn: null,
  dueAt: null,
  evidence: null,
  children: [],
  ...over,
});

const watch = (over: Partial<BossWatch> = {}): BossWatch => ({
  kind: "pr",
  repo: "acme/web",
  number: 12,
  branch: null,
  untilMerged: true,
  note: "Start the docs once it merges",
  dueAt: null,
  expiresAt: "2026-12-14T09:00:00Z",
  failures: 0,
  ...over,
});

const goal = item("Ship the export", {
  kind: "goal",
  children: [
    item("Agree the columns", { state: "done", evidence: "PR 12 merged" }),
    item("Build the CSV writer", { state: "doing", holder: { kind: "session", session: HELD }, ticket: "ACM-3", waitsOn: "review" }),
    item("Write the docs", { holder: { kind: "person" } }),
  ],
});

const work = (items: BossWorkItem[] = [goal], watches: BossWatch[] = [watch()]): BossWork => ({
  runtime: "conversation",
  conversations: [{ scope: "main", work: items, watches }],
});

const standing: BossStanding = {
  scope: "main",
  doing: "waiting",
  paused: null,
  failures: 0,
  pending: 0,
  openWork: 3,
  openWatches: 1,
  said: "Waiting on 1 watch and 3 open items.",
};

const desk: Agent = { hubId: "local", id: "desk", name: "Desk", model: null, provider: null, isDefault: true };

const session = (over: Partial<Session> = {}): Session => ({
  id: HELD,
  engine: "claude",
  name: "export-csv",
  goal: "Build the CSV writer",
  cwd: "/w/export",
  branch: null,
  origin: "desk",
  state: "working",
  live: true,
  cliSessionId: null,
  lastPrompt: null,
  lastReply: null,
  currentTool: null,
  pending: null,
  approvals: "desk",
  createdAt: "2026-12-11T08:00:00Z",
  updatedAt: "2026-12-11T08:00:00Z",
  ...over,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The hub's answers about the boss `desk`: `state`, `listed`. */
const serve = (state: () => Response, listed: () => Response) =>
  servePictures((url) => (url.pathname.endsWith("/desk/state") ? state() : url.pathname.endsWith("/desk/work") ? listed() : json({})));

beforeEach(() => {
  useChat.setState({ hubs: [{ id: "local", label: "This computer", url: "http://127.0.0.1:1", local: true, revision: "t" }], roster: [desk] });
  useOverview.setState({ manager: { agentId: "desk", level: "act" }, managerSupport: "yes" });
  useDesk.setState({ sessions: { [HELD]: session() } });
  useBossStates.setState({}, true);
  useBossWorks.setState({}, true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("what a session holds of a boss's work list", () => {
  it("is its most particular open item, read past case, and nothing once closed or for a classic boss", () => {
    const held = item("Build the CSV writer", { state: "waiting", holder: { kind: "session", session: HELD } });
    const parent = item("Ship the export", { kind: "goal", holder: { kind: "session", session: HELD }, children: [held] });
    expect(heldIn(work([parent]), HELD.toUpperCase())?.title).toBe("Build the CSV writer");
    expect(heldIn(work([{ ...parent, children: [{ ...held, state: "done" }] }]), HELD)?.title).toBe("Ship the export");
    expect(heldIn(work([{ ...held, state: "dropped" }]), HELD)).toBeNull();
    expect(heldIn({ ...work([held]), runtime: "classic" }, HELD)).toBeNull();
    expect(heldIn(null, HELD)).toBeNull();
  });

  it("shows on its tile while it holds it", () => {
    const { unmount } = render(<Tile session={session()} now={Date.now()} />);
    expect(document.querySelector(".boss-holding")).toBeNull();
    unmount();
    useBossWorks.setState({ "local/desk": work() });
    useBossStates.setState({ "local/desk": { runtime: "conversation", conversations: [standing] } });
    render(<Tile session={session()} now={Date.now()} />);
    const chip = document.querySelector(".boss-holding")!;
    expect(chip.textContent).toBe("holding: Build the CSV writer");
    expect(chip.getAttribute("title")).toBe("On Desk’s work list");
    act(() => useBossStates.setState({ "local/desk": { runtime: "classic", conversations: [] } }));
    expect(document.querySelector(".boss-holding")).toBeNull();
  });
});

describe("a watch, in words", () => {
  const now = Date.parse("2026-12-11T09:00:00Z");
  it("says what it waits on, never a run's id", () => {
    expect(watchWords(watch(), now)).toBe("PR #12 in acme/web, until it merges or closes");
    expect(watchWords(watch({ untilMerged: false }), now)).toBe("PR #12 in acme/web, until its checks are done");
    expect(watchWords(watch({ kind: "run", number: null }), now)).toBe("A CI run in acme/web, until it completes");
    expect(watchWords(watch({ kind: "branch", branch: "fix-retry" }), now)).toBe("Branch fix-retry in acme/web, until a pull request is opened from it");
    const at = "2026-12-11T16:00:00Z";
    expect(watchWords(watch({ kind: "time", repo: null, dueAt: at }), now)).toBe(`Until ${dayClock(at, now)}`);
  });
});

describe("the overseer's card, on the Floor", () => {
  it("shows a conversing boss's standing, work list and watches in plain words, with no ids", async () => {
    serve(
      () => json({ runtime: "conversation", conversations: [standing] }),
      () => json(work()),
    );
    render(<OverseerCard />);
    const card = await screen.findByRole("region", { name: "Desk oversees your crew" });
    expect(within(card).getByRole("status", { name: "Where Desk is" }).textContent).toContain("Waiting on 1 watch and 3 open items.");
    const list = await within(card).findByRole("group", { name: "Desk’s work list" });
    await waitFor(() => expect(list.textContent).toContain("Build the CSV writer"));
    expect(list.textContent).toContain("Work list · 3 open");
    expect(list.textContent).toContain("doing · held by export-csv · waits on review");
    expect(list.textContent).toContain("to do · held by you");
    expect(list.textContent).toContain("PR 12 merged");
    expect(list.textContent).toContain("ACM-3");
    const watches = within(card).getByRole("group", { name: "Desk’s watches" });
    expect(watches.textContent).toContain("PR #12 in acme/web, until it merges or closes");
    expect(watches.textContent).toContain("Start the docs once it merges");
    expect(within(card).getByRole("button", { name: "Message Desk" })).toBeTruthy();
    expect(card.textContent).not.toContain(HELD);
  });

  it("shows nothing for a classic boss, as before", async () => {
    const fetch = serve(
      () => json({ runtime: "classic", conversations: [] }),
      () => json(work()),
    );
    render(<OverseerCard />);
    await waitFor(() => expect(useBossStates.getState()["local/desk"]?.runtime).toBe("classic"));
    expect(screen.queryByRole("region")).toBeNull();
    expect(fetch.mock.calls.some((call: unknown[]) => String(call[0]).endsWith("/work"))).toBe(false);
  });

  it("shows where it stands alone on a hub that can't list its work", async () => {
    serve(
      () => json({ runtime: "conversation", conversations: [standing] }),
      () => json({ error: "not found" }, 404),
    );
    render(<OverseerCard />);
    const card = await screen.findByRole("region", { name: "Desk oversees your crew" });
    await waitFor(() => expect(useBossWorks.getState()["local/desk"]).toBeNull());
    expect(within(card).queryByRole("group", { name: "Desk’s work list" })).toBeNull();
  });
});
