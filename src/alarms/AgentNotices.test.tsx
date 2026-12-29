import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, HubAccount } from "../chat/types";
import { loadSettings, saveSettings, type Settings } from "../platform";
import type { NoticePrefs } from "../notices/api";

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(() => Promise.resolve()),
  invoke: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));

const hub = vi.hoisted(() => ({
  kept: null as NoticePrefs | null,
  refuse: false,
  puts: [] as NoticePrefs[],
  updates: null as { settings: Record<string, unknown> } | null,
  waiting: [] as unknown[],
}));
const DEFAULTS: NoticePrefs = {
  muted: false,
  slack_copy: false,
  voice_copy: true,
  quiet: null,
  quiet_important_through: false,
  per_hour: 10,
  important_per_hour: 3,
  time_zone: null,
};
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (_hub: unknown, method: string, path: string, body?: NoticePrefs) => {
    if (path.startsWith("/api/desk/notices?")) return { notices: hub.waiting.slice(0, 1), unseen: hub.waiting.length };
    expect(path).toBe("/api/desk/agents/ada/notice-prefs");
    if (method === "PUT") {
      hub.puts.push(body!);
      if (hub.refuse) throw new Error("The hub couldn’t keep that.");
      hub.kept = body!;
    }
    return { prefs: hub.kept ?? DEFAULTS };
  }),
  bossOf: () => ({ updates: () => Promise.resolve(hub.updates) }),
}));

const { useSettings } = await import("../settings/store");
const { useDesk } = await import("../hub/store");
const { useChat } = await import("../chat/store");
const { useOverview } = await import("../overview/store");
const { AgentNotices, withPatch } = await import("./AgentNotices");
const { resetAlarms, useAlarms } = await import("./store");
const { useUi } = await import("../shell/ui");
const { dmOf, levelOf, resetLevels } = await import("../unread/prefs");
const { resetMutes, setAgentLevel } = await import("../notices/mutes");

const ada = { hubId: "dw", id: "ada", name: "Ada" } as Agent;
const dw = { id: "dw", url: "http://dw", label: "DW", local: true } as HubAccount;
const older = { theme: "system", voice: false, voiceEngine: "cascade" } as Partial<Settings> as Settings;
const settled = () => act(async () => undefined);
const radio = (group: string, name: string) => within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name });
const shown = async () => {
  render(<AgentNotices agent={ada} />);
  await settled();
};

beforeEach(async () => {
  Object.assign(hub, { kept: null, refuse: false, puts: [], updates: null, waiting: [] });
  resetAlarms();
  resetLevels();
  resetMutes();
  useDesk.setState({ detached: false });
  useChat.setState({ hubs: [dw], roster: [ada], hubFeatures: { dw: new Set(["desk.notices"]) } });
  useOverview.setState({ manager: null });
  vi.mocked(loadSettings).mockResolvedValue({ ...older, agentNotices: { "dw/ada": { sound: "tone_then_voice", position: "top", system: true } as never } });
  await useSettings.getState().load();
});

afterEach(() => {
  cleanup();
});

describe("an agent's Notifications settings", () => {
  it("shows only for a hub that keeps notifications, and only in the main window", async () => {
    useChat.setState({ hubFeatures: { dw: new Set() } });
    const { unmount } = render(<AgentNotices agent={ada} />);
    await settled();
    expect(screen.queryByRole("heading", { name: "Notifications" })).toBeNull();
    unmount();
    useChat.setState({ hubFeatures: { dw: new Set(["desk.notices"]) } });
    useDesk.setState({ detached: true });
    await shown();
    expect(screen.queryByRole("heading", { name: "Notifications" })).toBeNull();
  });

  it("shows how the hub keeps them and how this computer shows them, keeping only what this Desk can show", async () => {
    await shown();
    expect(useSettings.getState().agentNotices).toEqual({ "dw/ada": { position: "top" } });
    expect(screen.getByRole("switch", { name: /Let Ada notify me/ }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByRole("checkbox", { name: /Pop up in Desk/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole("checkbox", { name: /system notification/ })).toBeNull();
    expect((screen.getByRole("checkbox", { name: /Also send me a Slack message/ }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole("checkbox", { name: /Say it on my phone’s voice device/ }) as HTMLInputElement).checked).toBe(true);
    expect(radio("What you hear", "Alarm only").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("group", { name: "Notifications an hour" }).textContent).toContain("10");
  });

  it("keeps the pop-up's look and sound on this computer, never on the hub", async () => {
    await shown();
    fireEvent.click(radio("Where it pops up", "Bottom left"));
    fireEvent.click(radio("What you hear", "Ada says it"));
    expect(vi.mocked(saveSettings).mock.lastCall![0].agentNotices).toEqual({ "dw/ada": { position: "bottom_left", sound: "voice" } });
    expect(hub.puts).toEqual([]);
  });

  it("mutes the agent on its hub, sending all of how you want them in this computer's time zone", async () => {
    await shown();
    fireEvent.click(screen.getByRole("switch", { name: /Let Ada notify me/ }));
    await settled();
    expect(hub.puts).toEqual([{ ...DEFAULTS, muted: true, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone }]);
    expect(screen.queryByRole("checkbox", { name: /Pop up in Desk/ })).toBeNull();
    expect(screen.getByRole("button", { name: /See history/ })).toBeTruthy();
  });

  it("is one switch with the sidebar's Notifications choice, and says what still rings", async () => {
    await shown();
    const it = () => screen.getByRole("switch", { name: /Let Ada notify me/ });
    fireEvent.click(it());
    expect(levelOf(dmOf("dw/ada"))).toBe("off");
    await settled();
    expect(it().textContent! + it().parentElement!.textContent!).toContain("Reminders you set still ring");
    await act(() => setAgentLevel("dw", "ada", "mine"));
    expect(it().getAttribute("aria-checked")).toBe("true");
    hub.refuse = true;
    await act(() => setAgentLevel("dw", "ada", "off"));
    expect(it().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(it());
    expect(it().getAttribute("aria-checked")).toBe("true");
    expect(levelOf(dmOf("dw/ada"))).toBe("mine");
  });

  it("sends changes one at a time, each with those before it", async () => {
    await shown();
    fireEvent.click(screen.getByRole("checkbox", { name: /Also send me a Slack message/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add quiet hours" }));
    await settled();
    expect(hub.puts.map(({ slack_copy, quiet }) => ({ slack_copy, quiet }))).toEqual([
      { slack_copy: true, quiet: null },
      { slack_copy: true, quiet: { from: "22:00:00", until: "07:00:00" } },
    ]);
    fireEvent.change(screen.getByLabelText("Quiet until"), { target: { value: "06:30" } });
    fireEvent.blur(screen.getByLabelText("Quiet until"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Let important ones through" }));
    await settled();
    expect(hub.kept).toMatchObject({ quiet: { from: "22:00:00", until: "06:30:00" }, quiet_important_through: true });
  });

  it("refuses quiet hours that start and end together, sending nothing", async () => {
    hub.kept = { ...DEFAULTS, quiet: { from: "22:00:00", until: "07:00:00" } };
    await shown();
    fireEvent.change(screen.getByLabelText("Quiet until"), { target: { value: "22:00" } });
    fireEvent.blur(screen.getByLabelText("Quiet until"));
    expect(screen.getByText("Quiet hours must start and end at different times.")).toBeTruthy();
    expect(hub.puts).toEqual([]);
  });

  it("puts back what stands when the hub refuses, and says why", async () => {
    await shown();
    hub.refuse = true;
    fireEvent.click(screen.getByRole("checkbox", { name: /Also send me a Slack message/ }));
    await settled();
    expect(screen.getByRole("alert").textContent).toContain("couldn’t keep that.");
    expect((screen.getByRole("checkbox", { name: /Also send me a Slack message/ }) as HTMLInputElement).checked).toBe(false);
  });

  it("holds the hourly limits to what the hub allows", async () => {
    hub.kept = { ...DEFAULTS, per_hour: 60, important_per_hour: 10 };
    await shown();
    const all = screen.getByRole("group", { name: "Notifications an hour" });
    const important = screen.getByRole("group", { name: "Important notifications an hour" });
    expect((within(all).getByRole("button", { name: /More/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(important).getByRole("button", { name: /More/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(withPatch(DEFAULTS, { per_hour: 2 })).toMatchObject({ per_hour: 2, important_per_hour: 2 });
  });

  it("copies the quiet hours of your updates once, when asked", async () => {
    useOverview.setState({ manager: { agentId: "ada" } as never });
    hub.updates = { settings: { quiet_hours: "23:00-06:30" } };
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Use my update quiet hours" }));
    await settled();
    expect(hub.kept?.quiet).toEqual({ from: "23:00:00", until: "06:30:00" });
    hub.updates = { settings: { quiet_hours: "" } };
    fireEvent.click(screen.getByRole("button", { name: "Use my update quiet hours" }));
    await settled();
    expect(screen.getByText("Your updates keep no quiet hours to copy.")).toBeTruthy();
    expect(hub.puts).toHaveLength(1);
  });

  it("tries a notification here, never through the hub", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Try it now" }));
    expect(useAlarms.getState().ringing).toEqual([expect.objectContaining({ kind: "notification", agent: "Ada", trial: true, name: "A test notification" })]);
    expect(hub.puts).toEqual([]);
  });
});

describe("its history", () => {
  it("says how many of the agent's wait for you, and opens its Notifications tab", async () => {
    hub.waiting = [{}, {}];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "See history · 2 unseen" }));
    expect(useUi.getState().agentTabs["dw/ada"]).toBe("notices");
  });
});
