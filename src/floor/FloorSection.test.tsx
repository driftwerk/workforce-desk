import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { useCharges } from "../crew/chargeStore";
import { useHubLayout } from "../groups/hubLayout";
import type { Layout } from "../groups/model";
import { useDesk } from "../hub/store";
import type { BossView, ChargeView, Need, PlanProgress, Session, Work } from "../hub/types";
import { servePictures } from "../pictures/testing";
import { useBossStates, useBossWorks } from "../rooms/bossState";
import { useSettings } from "../settings/store";
import { DeskTile, FloorSection, PlanProgressCard, SealedNotes, handledOf, handledSaid, useFolded } from "./FloorSection";
import { useOverview } from "../overview/store";
import type { FloorNeed, FloorWork } from "./merge";
import { NeedsJump } from "./NeedsJump";
import { MAIN, floorSections, sealedSection, sectionDomId, type Section } from "./sections";
import { NOW, agent, approval, at, need, session, work } from "./testing";
import { clock } from "./time";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emitTo: vi.fn(() => Promise.resolve()) }));

const layout: Layout = {
  groups: [
    { id: "acme", name: "Acme", collapsed: false, items: ["session:s-web", "session:s-api"] },
    { id: "personal", name: "Personal", collapsed: false, items: ["session:s-dot"] },
    { id: "globex", name: "Globex", collapsed: false, items: [] },
    { id: "old", name: "Old work", collapsed: false, items: ["session:s-old"] },
  ],
  ungrouped: { collapsed: false, items: [] },
};

const SARAH: BossView = {
  scope: { kind: "group", group: "acme" },
  agent: "sarah",
  name: "Sarah",
  level: "act",
  state: "working",
  spend: {
    budget: "b1",
    period: "day",
    unit: "usd",
    used: 18.2,
    of: 40,
    status: "under",
    onExceed: "warn",
    from: at(600),
    to: at(-600),
  } as BossView["spend"],
};
const MIA: BossView = { scope: { kind: "group", group: "globex" }, agent: "mia", name: "Mia", level: "suggest", state: "idle", paused: "over her day budget" };
const DESK: BossView = { scope: { kind: "ungrouped" }, agent: "desk", name: "Desk", level: "act", state: "idle" };

const local = <T extends Need | Work>(item: T, key: string) => ({ ...item, hubId: "local", local: true, key, stale: false });
const fn = (n: Need): FloorNeed => local(n, `local/${n.id}`);
const fw = (w: Work): FloorWork => local(w, `local/${w.who.id}@${w.since}`);

const checkout: PlanProgress = {
  id: "p1",
  goal: "Checkout v2",
  group: "acme",
  boss: "sarah",
  bossName: "Sarah",
  state: "running",
  progress: { done: 3, doing: 3, review: 0, ready: 1, blocked: 1, waiting: 0, total: 8, next: ["ACM-16"] },
};

const built = (): Section[] => {
  const out = floorSections(
    {
      needs: [
        fn(approval("ap1", "s-web", { ask: "Run git push --force?", why: "Sarah can’t answer this one: it rewrites history.", group: "acme", boss: "sarah", since: at(40) })),
        fn(need("q-dot", session("s-dot", "dotfiles"), { ask: "Remove the old backup folder?", group: "personal", since: at(20) })),
        fn(need("q-old", session("s-old", "old-site"), { ask: "Which branch?", group: "old", since: at(5) })),
      ],
      working: [
        fw(work(session("s-web", "acme-web"), { group: "acme", boss: "sarah", gist: { purpose: null, now: "Rebasing onto main.", at: at(1) } })),
        fw(work(session("s-api", "acme-api"), { group: "acme", boss: "sarah", since: at(12) })),
        fw(work(session("s-dot", "dotfiles"), { group: "personal" })),
      ],
      done: [fw(work(session("s-api", "acme-api"), { group: "acme", since: at(90), endedAt: at(60), outcome: "finished" }))],
    },
    { bosses: [DESK, SARAH, MIA], sealed: ["old"], plans: [checkout] },
    layout,
  );
  if (out.kind !== "sections") throw new Error("flat");
  return out.sections;
};

const of = (id: string) => built().find((s) => s.id === id)!;

const charge = (session: string): ChargeView => ({
  session,
  group: "acme",
  boss: "sarah",
  bossName: "Sarah",
  how: "started",
  wheel: "boss",
  wheelSince: null,
  since: at(30),
  releasedAt: null,
});

const live = (id: string): Session => ({ id, name: id, engine: "claude", state: "working", live: true, origin: "desk", cwd: "/work" }) as Session;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  useSettings.setState({ loaded: true, groups: [], sessionNames: {} });
  useFolded.setState({ folded: {} });
  useCharges.setState({ bySession: { "s-web": charge("s-web") } });
  useDesk.setState({ sessions: { "s-web": live("s-web"), "s-api": live("s-api"), "s-dot": live("s-dot") }, restore: [], rooms: {} });
  // After the hub: a new hub starts from Desk's own layout until its snapshot.
  useHubLayout.setState({ layout, kept: true });
  useChat.setState({
    panelAgent: null,
    hubs: [{ id: "local", label: "This computer", url: "http://127.0.0.1:1", local: true, revision: "t" }],
    roster: [
      { hubId: "local", id: "desk", name: "Desk", model: null, provider: null, isDefault: true },
      { hubId: "local", id: "sarah", name: "Sarah", model: null, provider: null, isDefault: false },
      { hubId: "local", id: "mia", name: "Mia", model: null, provider: null, isDefault: false },
    ],
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useHubLayout.setState({ layout: null, kept: null });
});

describe("a group's section", () => {
  it("heads with the group, who runs it, how and how far its budget has gone, and messages its boss", () => {
    render(<FloorSection section={of("acme")} now={NOW} />);
    const sec = screen.getByRole("region", { name: "Acme" });
    expect(within(sec).getByRole("heading", { level: 2 }).textContent).toBe("Acme");
    expect(within(sec).getByText(/^Sarah runs it/).textContent).toBe("Sarah runs it · working · Act · $18.20 of $40 today · 45%");
    fireEvent.click(within(sec).getByRole("button", { name: "Message Sarah" }));
    expect(useChat.getState().panelAgent).toBe("local/sarah");
  });

  it("says why each need reached you, shows its plan's progress, and marks whose each working session is", () => {
    render(<FloorSection section={of("acme")} now={NOW} />);
    const sec = screen.getByRole("region", { name: "Acme" });
    const needs = within(sec).getByRole("group", { name: "Needs you · 1" });
    expect(within(needs).getByText("Sarah can’t answer this one: it rewrites history.")).toBeTruthy();
    expect(within(needs).getByRole("button", { name: /^Allow “Run git push --force\?”/ })).toBeTruthy();
    const plan = within(sec).getByRole("group", { name: "Plan: Checkout v2" });
    expect(plan.textContent).toContain("3 of 8 done · 3 running · next ACM-16");
    expect(within(plan).getByRole("img").getAttribute("aria-label")).toBe("3 done, 3 doing, 1 ready, 1 blocked");
    const web = within(sec).getByRole("article", { name: "acme-web" });
    expect(within(web).getByText("Sarah’s")).toBeTruthy();
    expect(within(web).getByText("Rebasing onto main.")).toBeTruthy();
    expect(within(web).getByText("Claude Code")).toBeTruthy();
    expect(within(within(sec).getByRole("article", { name: "acme-api" })).getByText("yours")).toBeTruthy();
    fireEvent.click(within(sec).getByRole("button", { name: "Done today · 1" }));
    expect(within(sec).getAllByText("acme-api").length).toBeGreaterThan(1);
  });

  it("shows its boss's work list in place of its plans while the boss runs as one conversation, and which item a session holds", async () => {
    const said = { scope: "acme", doing: "running", paused: null, failures: 0, pending: 0, openWork: 1, openWatches: 0, said: "Working." };
    const task = { kind: "task", title: "Rebase onto main", detail: "", state: "doing", holder: { kind: "session", session: "s-web" }, ticket: null, pr: null, waitsOn: null, dueAt: null, evidence: null, children: [] };
    const answer = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    servePictures((url) =>
      url.pathname.endsWith("/sarah/state")
        ? answer({ runtime: "conversation", conversations: [said] })
        : url.pathname.endsWith("/sarah/work")
          ? answer({ runtime: "conversation", conversations: [{ scope: "acme", work: [task], moreWork: 0, watches: [] }] })
          : answer({}),
    );
    try {
      render(<FloorSection section={of("acme")} now={NOW} />);
      const sec = screen.getByRole("region", { name: "Acme" });
      const list = await within(sec).findByRole("group", { name: "Sarah’s work list" });
      await waitFor(() => expect(list.textContent).toContain("Rebase onto main"));
      expect(within(sec).queryByRole("group", { name: "Plan: Checkout v2" })).toBeNull();
      expect(within(within(sec).getByRole("article", { name: "acme-web" })).getByText("holding: Rebase onto main")).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
      useBossStates.setState({}, true);
      useBossWorks.setState({}, true);
    }
  });

  it("keeps its plans, and shows no work list, while its boss is classic", async () => {
    const fetch = servePictures((url) =>
      new Response(JSON.stringify(url.pathname.endsWith("/sarah/state") ? { runtime: "classic", conversations: [] } : {}), { headers: { "content-type": "application/json" } }),
    );
    try {
      render(<FloorSection section={of("acme")} now={NOW} />);
      await waitFor(() => expect(useBossStates.getState()["local/sarah"]?.runtime).toBe("classic"));
      const sec = screen.getByRole("region", { name: "Acme" });
      expect(within(sec).getByRole("group", { name: "Plan: Checkout v2" })).toBeTruthy();
      expect(within(sec).queryByRole("group", { name: "Sarah’s work list" })).toBeNull();
      expect(fetch.mock.calls.some((call: unknown[]) => String(call[0]).includes("/work"))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      useBossStates.setState({}, true);
    }
  });

  it("keeps its needs in view when collapsed, and nothing else", () => {
    render(<FloorSection section={of("acme")} now={NOW} />);
    const sec = screen.getByRole("region", { name: "Acme" });
    fireEvent.click(within(sec).getByRole("button", { name: "Collapse Acme" }));
    expect(within(sec).getByRole("button", { name: "Expand Acme" }).getAttribute("aria-expanded")).toBe("false");
    expect(within(sec).getByRole("group", { name: "Needs you · 1" })).toBeTruthy();
    expect(within(sec).queryByRole("group", { name: "Plan: Checkout v2" })).toBeNull();
    expect(within(sec).queryByRole("article")).toBeNull();
    expect(within(sec).queryByText(/Done today/)).toBeNull();
    fireEvent.click(within(sec).getByRole("button", { name: "Expand Acme" }));
    expect(within(sec).getAllByRole("article")).toHaveLength(2);
  });

  it("says when its boss is held, and has no needs list with none", () => {
    render(<FloorSection section={of("globex")} now={NOW} />);
    const sec = screen.getByRole("region", { name: "Globex" });
    expect(within(sec).getByText(/^Mia runs it/).textContent).toBe("Mia runs it · paused · over her day budget · Suggest");
    expect(within(sec).queryByRole("group", { name: /^Needs you/ })).toBeNull();
    expect(within(sec).getByText("Nothing here needs you, and nothing is running.")).toBeTruthy();
  });
});

describe("the main boss's section", () => {
  it("is everything else, run by the main boss, and its grouped items keep their group's chip", () => {
    render(<FloorSection section={of(MAIN)} now={NOW} />);
    const sec = screen.getByRole("region", { name: "Desk, everything else" });
    expect(within(sec).getByText(/^Desk runs it/).textContent).toBe("Desk runs it · idle · Act · ungrouped, and Personal (no boss of its own)");
    expect(within(sec).getByRole("button", { name: "Message Desk" })).toBeTruthy();
    const need = within(sec).getByRole("listitem");
    expect(within(need).getByTitle("In Personal")).toBeTruthy();
    expect(within(within(sec).getByRole("article", { name: "dotfiles" })).getByTitle("In Personal")).toBeTruthy();
  });
});

describe("a sealed group's section", () => {
  it("says no one oversees it, and offers no one to message", () => {
    render(<FloorSection section={of(sealedSection("old"))} now={NOW} />);
    const sec = screen.getByRole("region", { name: "Old work" });
    expect(within(sec).getByText("No one oversees it now · what it asks comes to you")).toBeTruthy();
    expect(within(sec).queryByRole("button", { name: /^Message/ })).toBeNull();
    expect(within(sec).getByRole("group", { name: "Needs you · 1" })).toBeTruthy();
  });
});

describe("a plan's progress", () => {
  it("says a proposed plan waits for you, and why a paused one is paused", () => {
    const { rerender } = render(<PlanProgressCard plan={{ ...checkout, state: "proposed" }} />);
    expect(screen.getByText("Waiting for you")).toBeTruthy();
    rerender(<PlanProgressCard plan={{ ...checkout, state: "paused", pausedWhy: "budget" }} />);
    expect(screen.getByRole("group", { name: "Plan: Checkout v2" }).textContent).toContain("3 of 8 done · 3 running · paused: budget");
    rerender(<PlanProgressCard plan={{ ...checkout, state: "paused", paused: "plan_limit", pausedWhy: "by plan limit until Fri 09:00: your weekly ChatGPT plan is at 88%, over your 80% limit" }} />);
    expect(screen.getByRole("group", { name: "Plan: Checkout v2" }).textContent).toContain("3 of 8 done · 3 running · paused by plan limit until Fri 09:00");
    expect(screen.getByRole("group", { name: "Plan: Checkout v2" }).textContent).not.toContain("88%");
    expect(screen.queryByText("ACM-16")).toBeNull();
  });
});

describe("the jump bar", () => {
  it("lists each section's needs in the sections' order, and takes the Floor to one", () => {
    const sections = built();
    expect(sections.map((s) => s.id)).toEqual(["acme", MAIN, sealedSection("old"), "globex"]);
    render(
      <>
        <NeedsJump sections={sections} />
        {sections.map((s) => (
          <FloorSection key={s.id} section={s} now={NOW} />
        ))}
      </>,
    );
    const bar = screen.getByRole("navigation", { name: "Needs you, by group" });
    expect(within(bar).getAllByRole("button").map((b) => b.textContent)).toEqual(["Acme 1", "Desk 1", "Old work 1"]);
    const target = document.getElementById(sectionDomId(MAIN))!;
    const scroll = vi.fn();
    target.scrollIntoView = scroll;
    fireEvent.click(within(bar).getByRole("button", { name: "Desk: 1 needs you" }));
    expect(scroll).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    // The total is the sections' sum.
    expect(sections.reduce((n, s) => n + s.needs.length, 0)).toBe(3);
  });

  it("is not there when nothing needs you", () => {
    const { container } = render(<NeedsJump sections={built().map((s) => ({ ...s, needs: [] }))} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("other hubs on a section", () => {
  it("shows an agent of another hub working in the group the sidebar has it in", () => {
    const out = floorSections(
      { needs: [], working: [{ ...work(agent("scout", "Scout"), { group: "globex" }), hubId: "b", local: false, key: "b/scout", stale: false }], done: [] },
      { bosses: [DESK, SARAH], sealed: [], plans: [] },
      { ...layout, groups: layout.groups.map((g) => (g.id === "acme" ? { ...g, items: [...g.items, "agent:b/scout"] } : g)) },
    );
    if (out.kind !== "sections") throw new Error("flat");
    useChat.setState((s) => ({ roster: [...s.roster, { hubId: "b", id: "scout", name: "Scout", model: null, provider: null, isDefault: false }] }));
    render(<FloorSection section={out.sections.find((s) => s.id === "acme")!} now={NOW} />);
    const tile = screen.getByRole("article", { name: "Scout" });
    // An agent has no engine chip and is no one's charge.
    expect(within(tile).queryByText("yours")).toBeNull();
  });
});

describe("what Desk shows that no hub has a turn for", () => {
  it("draws a blocked session with nothing asked in its blocked tone, saying so", () => {
    render(<DeskTile item={{ key: "session:s-api", who: { kind: "session", id: "s-api" }, name: "acme-api", engine: "codex", text: "Stripe intents", look: "blocked" }} chip={null} />);
    const tile = screen.getByRole("article", { name: "acme-api" });
    expect(tile.classList.contains("fsec-tile-blocked")).toBe(true);
    expect(within(tile).getByText("Blocked, nothing asked").className).toContain("state-blocked");
    expect(within(tile).getByText("Codex")).toBeTruthy();
    expect(within(tile).getByText("yours")).toBeTruthy();
  });

  it("counts it in its section's Working, beside the hubs' turns", () => {
    const acme = { ...of("acme"), desk: [{ key: "session:s-x", who: { kind: "session" as const, id: "s-x" }, name: "acme-x", engine: "claude" as const, text: null, look: "blocked" as const }] };
    render(<FloorSection section={acme} now={NOW} />);
    const sec = screen.getByRole("region", { name: "Acme" });
    expect(within(sec).getByText("Working · 3")).toBeTruthy();
    expect(within(sec).getAllByRole("article")).toHaveLength(3);
  });
});

describe("a turn Desk can't put to anyone", () => {
  it("still draws, by what the hub calls it, so drawn and counted agree", () => {
    const acme = { ...of("acme"), working: [fw(work(session("s-turn", "at-dm-d4774cbb6c89"), { group: "acme" }))] };
    render(<FloorSection section={acme} now={NOW} />);
    const sec = screen.getByRole("region", { name: "Acme" });
    expect(within(sec).getByText("Working · 1")).toBeTruthy();
    expect(within(sec).getAllByRole("article")).toHaveLength(1);
  });
});

describe("a sealed group on the flat Floor", () => {
  it("says no one oversees it, naming what's in it", () => {
    render(<SealedNotes notes={[{ group: { id: "old", name: "Old work" }, items: [fn(need("q-old", session("s-old", "old-site"), { group: "old" }))] }]} />);
    expect(screen.getByRole("note").textContent).toBe("No one oversees Old work now · old-site is yours alone. Give Old work a boss from its menu in the sidebar.");
  });
});

describe("the jump bar, for someone who asked for less motion", () => {
  it("jumps without the smooth scroll", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(prefers-reduced-motion: reduce)" }) as MediaQueryList);
    const sections = built();
    render(
      <>
        <NeedsJump sections={sections} />
        {sections.map((s) => (
          <FloorSection key={s.id} section={s} now={NOW} />
        ))}
      </>,
    );
    const scroll = vi.fn();
    document.getElementById(sectionDomId("acme"))!.scrollIntoView = scroll;
    fireEvent.click(screen.getByRole("button", { name: "Acme: 1 needs you" }));
    expect(scroll).toHaveBeenCalledWith({ block: "start", behavior: "auto" });
    vi.unstubAllGlobals();
  });
});

describe("a piece of work handed to another engine", () => {
  it("is one tile, saying where it came from, and its options offer continuing it elsewhere", () => {
    const out = floorSections(
      {
        needs: [],
        working: [
          fw(
            work({ ...session("s-api", "acme-api"), engine: "codex" }, {
              group: "acme",
              boss: "sarah",
              continued: { from: "s-old-api", engine: "claude", at: at(18) },
            }),
          ),
        ],
        done: [],
      },
      { bosses: [DESK, SARAH], sealed: [], plans: [] },
      layout,
    );
    if (out.kind !== "sections") throw new Error("flat");
    render(<FloorSection section={out.sections.find((s) => s.id === "acme")!} now={NOW} />);
    const tile = screen.getByRole("article", { name: "acme-api" });
    expect(within(tile).getByText(`from Claude Code · ${clock(at(18))}`)).toBeTruthy();
    expect(within(tile).getByTitle(/^continued from Claude Code/)).toBeTruthy();
    expect(within(tile).getByText("Codex")).toBeTruthy();
    fireEvent.click(within(tile).getByRole("button", { name: "acme-api options" }));
    expect(screen.getByRole("menuitem", { name: "Continue in…" })).toBeTruthy();
  });
});

describe("how much a boss handled today", () => {
  afterEach(() => useOverview.setState({ manager: null }));

  it("is said beside who runs it, as this computer's hub counts it", () => {
    useOverview.setState({
      manager: {
        agentId: "desk",
        level: "act",
        handled: { own: 0, preference: 0, escalated: 0, personFirst: 0 },
        bosses: [{ agentId: SARAH.agent, name: "Sarah", group: "acme", level: "act", handled: { own: 19, preference: 4, escalated: 1, personFirst: 1 } }],
      },
    });
    render(<FloorSection section={of("acme")} now={NOW} />);
    expect(screen.getByText(/^Sarah runs it/).textContent).toBe(
      "Sarah runs it · working · Act · $18.20 of $40 today · 45% · handled 23 of 25 itself today, 4 by your preferences",
    );
    cleanup();
    // A day with no needs says nothing of it.
    render(<FloorSection section={of(MAIN)} now={NOW} />);
    expect(screen.getByText(/^Desk runs it/).textContent).not.toContain("handled");
  });

  it("reads as the hub's sentence", () => {
    expect(handledSaid({ own: 2, preference: 0, escalated: 1, personFirst: 0 })).toBe("handled 2 of 3 itself today");
    expect(handledSaid(null)).toBeNull();
    expect(handledOf(null, "x")).toBeNull();
  });
});
