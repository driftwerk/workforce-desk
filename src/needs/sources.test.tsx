import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import type { Need, SourceChange, SourceSetting } from "./api";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));

const setting = (from: SourceSetting["from"], over: Partial<SourceSetting> = {}): SourceSetting => ({
  from,
  enabled: true,
  loudness: from === "sessions" || from === "agents" ? "right_away" : "roundup",
  scope: { accounts: [], people: [], dms: true, mentions: true, channels: [], boards: [] },
  live: ["sessions", "agents", "email", "slack"].includes(from),
  ...over,
});

/** A hub's Needs you sources and list for tests, as the hub answers. */
class SourcesHub {
  sources: SourceSetting[] = (["sessions", "agents", "email", "slack", "calendar", "promises", "tickets"] as const).map((f) => setting(f));
  items: Need[] = [];
  calls: { method: string; path: string; body?: unknown }[] = [];
  answer(method: string, path: string, body?: unknown): unknown {
    this.calls.push({ method, path, body });
    if (method === "GET" && path === "/api/desk/needs-you/sources") return { sources: this.sources };
    if (method === "GET" && path === "/api/desk/needs-you") return { items: this.items };
    const from = /^\/api\/desk\/needs-you\/sources\/(\w+)$/.exec(path)?.[1];
    if (method === "PUT" && from) {
      const change = body as SourceChange;
      if (from === "sessions" && change.boards) throw new HubError(400, "Boards are for tickets only.");
      const { enabled, loudness, ...scope } = change;
      this.sources = this.sources.map((s) =>
        s.from === from ? { ...s, enabled: enabled ?? s.enabled, loudness: loudness ?? s.loudness, scope: { ...s.scope, ...scope } } : s,
      );
      return { source: this.sources.find((s) => s.from === from) };
    }
    const [, id, act] = /^\/api\/desk\/needs-you\/([^/]+)\/(\w+)$/.exec(path) ?? [];
    const item = this.items.find((x) => x.id === id)!;
    if (act === "wake") Object.assign(item, { state: "open", snoozedUntil: undefined });
    return { item: { ...item } };
  }
}

const hubs = vi.hoisted(() => new Map<string, SourcesHub>());
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, method: string, path: string, body?: unknown) => hubs.get(hub.id)!.answer(method, path, body)),
}));

const { useChat } = await import("../chat/store");
const { useDesk } = await import("../hub/store");
const { NEEDS_FEATURE, NEEDS_SOURCES_FEATURE } = await import("./api");
const { needsMoved, resetNeeds, useNeedsYou } = await import("./store");
const { NeedsYou, NOT_YET, namesOf } = await import("../settings/NeedsYou");
const { NeedsRoundup, readRoundup } = await import("./NeedsRoundup");
const { NeedsSection } = await import("./NeedsSection");
const { OverseerBody, overseerShown } = await import("../rooms/Overseer");

const dw = { id: "dw", url: "http://dw", label: "DW", local: true } as HubAccount;
let hub: SourcesHub;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));

const need = (id: string, over: Partial<Need> = {}): Need => ({
  id,
  boss: "desk",
  kind: "decision",
  state: "open",
  blocking: true,
  title: `Erase the staging records ${id}?`,
  what: "acme-web asks: “May I erase the staging records?”",
  since: "2026-12-22T06:00:00Z",
  choices: [],
  forYou: false,
  undo: false,
  channel: `needs-you-erase-${id}`,
  ...over,
});

beforeEach(() => {
  hub = new SourcesHub();
  hubs.set("dw", hub);
  resetNeeds();
  useChat.setState({ hubs: [dw], hubFeatures: { dw: new Set([NEEDS_FEATURE, NEEDS_SOURCES_FEATURE]) } });
  useDesk.setState({ view: "rooms" });
});

afterEach(() => cleanup());

describe("Settings → Needs you", () => {
  it("shows each source, says which Desk doesn't collect from yet, and keeps a switch", async () => {
    render(<NeedsYou />);
    await settled();
    expect(screen.getByRole("switch", { name: /Sessions/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Only mail that asks something of you, never newsletters or receipts.")).toBeTruthy();
    expect(screen.getByText(`Invitations that wait on your answer. ${NOT_YET}`)).toBeTruthy();
    expect(screen.queryByText(/Questions your sessions ask.*later version/)).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: /Email/ }));
    await settled();
    expect(hub.calls.at(-1)).toEqual({ method: "PUT", path: "/api/desk/needs-you/sources/email", body: { enabled: false } });
    expect(screen.getByRole("switch", { name: /Email/ }).getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByRole("radiogroup", { name: "How email reach you" })).toBeNull();
  });

  it("sets how loudly a source reaches you, and who in Slack counts", async () => {
    render(<NeedsYou />);
    await settled();
    fireEvent.click(screen.getAllByRole("radio", { name: "Only in the list" })[0]!);
    await settled();
    expect(hub.calls.at(-1)).toEqual({ method: "PUT", path: "/api/desk/needs-you/sources/sessions", body: { loudness: "ask" } });
    fireEvent.click(screen.getByRole("switch", { name: "@mentions" }));
    await settled();
    expect(hub.calls.at(-1)?.body).toEqual({ mentions: false });
    const from = screen.getAllByRole("textbox", { name: "Only from" })[1]!;
    fireEvent.change(from, { target: { value: " Ann, , Bo " } });
    fireEvent.blur(from);
    await settled();
    expect(hub.calls.at(-1)).toEqual({ method: "PUT", path: "/api/desk/needs-you/sources/slack", body: { people: ["Ann", "Bo"] } });
    const calls = hub.calls.length;
    fireEvent.blur(from);
    expect(hub.calls.length).toBe(calls);
  });

  it("says a refused change beside its source, which stays as it was", async () => {
    render(<NeedsYou />);
    await settled();
    const answer = hub.answer.bind(hub);
    hub.answer = (method, path, body) => {
      if (method === "PUT") throw new HubError(400, "Desk couldn't keep that just now; try again in a moment.");
      return answer(method, path, body);
    };
    fireEvent.click(screen.getByRole("switch", { name: /Email/ }));
    await settled();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("couldn't keep that");
    expect(alert.closest(".needs-source")?.textContent).toContain("Email");
    expect(screen.getByRole("switch", { name: /Email/ }).getAttribute("aria-checked")).toBe("true");
  });

  it("says what the hub refused, and that no workspace keeps a list when none does", async () => {
    hub.answer = () => {
      throw new HubError(400, "Desk couldn't read that just now.");
    };
    render(<NeedsYou />);
    await settled();
    expect(screen.getByRole("alert").textContent).toContain("couldn't read that");
    cleanup();
    useChat.setState({ hubFeatures: { dw: new Set([NEEDS_FEATURE]) } });
    render(<NeedsYou />);
    expect(screen.getByText(/None of your workspaces keeps a Needs you list yet/)).toBeTruthy();
  });

  it("reads names as typed, comma-separated", () => {
    expect(namesOf(" Ann ,,Bo, ")).toEqual(["Ann", "Bo"]);
    expect(namesOf("")).toEqual([]);
  });
});

const ROUNDUP =
  "**Good morning. 2 things need you today, 1 of them is holding up work.**\n\n- Erase for good?\n- Reply to the auditors\n\nDone since yesterday without you: 3 pull requests merged.";

describe("the morning roundup", () => {
  it("reads its headline, a line per item and what was done", () => {
    expect(readRoundup(ROUNDUP, ["a", "b"])).toEqual({
      headline: "Good morning. 2 things need you today, 1 of them is holding up work.",
      lines: [
        { id: "a", text: "Erase for good?" },
        { id: "b", text: "Reply to the auditors" },
      ],
      rest: ["Done since yesterday without you: 3 pull requests merged."],
    });
  });

  it("is shown from its extras, each row opening its item, a settled one struck through", async () => {
    hub.items = [need("a"), need("b", { blocking: false, state: "answered", title: "Reply to the auditors" })];
    await needsMoved(dw);
    expect(overseerShown({ needsList: ["a", "b"] })).toBe(true);
    expect(overseerShown({ needsList: [] })).toBe(false);
    render(<OverseerBody extras={{ needsList: ["a", "b", "gone"] }} content={ROUNDUP} />);
    expect(screen.getByText("Good morning. 2 things need you today, 1 of them is holding up work.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reply to the auditors" }).className).toContain("settled");
    expect(screen.getAllByRole("button")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Erase the staging records a?" }));
    expect(useNeedsYou.getState().picked).toEqual({ hubId: "dw", id: "a" });
    expect(useDesk.getState().view).toBe("needs");
  });

  it("shows a line it lists that this computer hasn't read as the hub wrote it", () => {
    render(<NeedsRoundup content={ROUNDUP} ids={["x", "y"]} />);
    expect((screen.getByRole("button", { name: "Erase for good?" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("the snoozed fold", () => {
  it("wakes an item in place", async () => {
    hub.items = [need("a"), need("c", { state: "snoozed", snoozedUntil: "2026-12-23T09:00:00Z", title: "Rename the service" })];
    render(<NeedsSection />);
    await needsMoved(dw);
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 snoozed" }));
    fireEvent.click(screen.getByRole("button", { name: "Wake Rename the service" }));
    await settled();
    expect(hub.calls.at(-1)).toEqual({ method: "POST", path: "/api/desk/needs-you/c/wake", body: {} });
    expect(useNeedsYou.getState().items.dw?.[1]?.state).toBe("open");
  });
});
