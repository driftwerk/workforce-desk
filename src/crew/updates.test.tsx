import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import type { Agent, HubAccount } from "../chat/types";
import { DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import type { BossUpdates, RoundupAsked } from "../hub/types";
import { useBossUpdatesOf } from "../rooms/bossState";
import type { DeskSocket, DeskTransport } from "../hub/transport";
import { useUi } from "../shell/ui";
import { useAgentConfigs } from "./agentBrain";
import { type PresetName, readUpdates, wireOf, withPreset } from "./cadence";
import { UpdatesCard, UpdatesSettings } from "./Updates";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve()),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emitTo: vi.fn(() => Promise.resolve()),
}));

const BOSS = { id: "desk", hubId: "local", name: "Desk" } as Agent;
let config: string;
let asked: { method: string; path: string; text?: string }[];
/** Holds each config write until released, when set. */
let held: (() => void)[] | null = null;

const transport: DeskTransport = {
  fetch: async (method, path, body) => {
    asked.push({ method, path, text: body ? String(body.data) : undefined });
    if (path.endsWith("/config") && method === "PUT") {
      if (held) await new Promise<void>((go) => held!.push(go));
      config = String(body!.data);
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/config")) return new Response(config, { status: 200 });
    if (path === "/api/desk/updates/desk") return Response.json({ nextRoundup: "2026-11-16T10:00:00Z" });
    if (path === "/api/desk/updates/desk/roundup") return new Response(null, { status: 204 });
    return new Response("{}", { status: 404 });
  },
  socket: () => ({}) as DeskSocket,
};

beforeEach(() => {
  held = null;
  asked = [];
  config = '[oversight]\nenabled = true\nlevel = "full"\n';
  useAgentConfigs.setState({ configs: { "local/desk": config } });
  useDesk.setState({ hub: new DeskHub(transport) });
});
afterEach(() => {
  cleanup();
  useDesk.setState({ hub: null });
});

describe("the Updates card beside the boss's chat", () => {
  it("says what it does now and when the next roundup comes", async () => {
    render(<UpdatesCard agent={BOSS} />);
    expect(screen.getByRole("radio", { name: "Balanced" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Right away:")).toBeTruthy();
    expect(await screen.findByText(/Next roundup \d\d:\d\d/)).toBeTruthy();
  });

  it("writes a preset to the boss's config, keeping the rest", async () => {
    render(<UpdatesCard agent={BOSS} />);
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Roundups only" })));
    await vi.waitFor(() => expect(config).toContain('problems = "roundup"'));
    expect(config).toContain('level = "full"');
    expect(screen.getByRole("radio", { name: "Roundups only" }).getAttribute("aria-checked")).toBe("true");
  });

  it("asks for a roundup now, and opens the settings in full", async () => {
    render(<UpdatesCard agent={BOSS} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Roundup now" })));
    expect(asked.some((a) => a.method === "POST" && a.path === "/api/desk/updates/desk/roundup")).toBe(true);
    expect(await screen.findByText("It’s on its way.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change…" }));
    expect(useUi.getState().agentTabs["local/desk"]).toBe("settings");
  });

  it("isn't shown for an agent that doesn't oversee", () => {
    useAgentConfigs.setState({ configs: { "local/desk": "" } });
    const { container } = render(<UpdatesCard agent={BOSS} />);
    expect(container.textContent).toBe("");
  });
});

describe("Settings › Updates", () => {
  it("keeps two quick changes on screen while the first is still being written", async () => {
    held = [];
    render(<UpdatesSettings agent={BOSS} />);
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Finished: Right away" })));
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Every 2 h" })));
    expect((screen.getByRole("radio", { name: "Finished: Right away" }) as HTMLInputElement).checked).toBe(true);
    // The first write lands: the second change stays shown.
    await vi.waitFor(() => expect(held!.length).toBe(1));
    await act(async () => held!.shift()!());
    expect(screen.getByRole("radio", { name: "Every 2 h" }).getAttribute("aria-checked")).toBe("true");
    await vi.waitFor(() => expect(held!.length).toBe(1));
    await act(async () => held!.shift()!());
    await vi.waitFor(() => expect(config).toContain('roundup = "2h"'));
    expect(config).toContain('finished = "right_away"');
    expect(screen.getByRole("status").textContent).toBe("Saved.");
  });

  it("won't hold news for roundups that never come, and says why", async () => {
    render(<UpdatesSettings agent={BOSS} />);
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Never" })));
    expect((await screen.findByRole("alert")).textContent).toMatch(/With no roundups, finished work and progress would never be told/);
    expect(screen.getByRole("radio", { name: "Hourly" }).getAttribute("aria-checked")).toBe("true");
    expect(asked.some((a) => a.method === "PUT")).toBe(false);
  });

  it("says when the file holds what the hub won't take", () => {
    useAgentConfigs.setState({ configs: { "local/desk": '[oversight]\nenabled = true\n\n[oversight.updates]\nroundup = "5m"\n' } });
    render(<UpdatesSettings agent={BOSS} />);
    expect(screen.getByRole("alert").textContent).toMatch(/How often the roundup comes must be .* isn’t overseeing anything/);
  });
});

describe("a boss that runs as one conversation", () => {
  const HUB: HubAccount = { id: "local", label: "This Mac", url: "https://local.test", local: true, revision: "t" };
  const PATH = "/api/desk/boss/desk/updates";
  const SETTINGS = {
    needs_you: "right_away",
    problems: "right_away",
    finished: "roundup",
    progress: "roundup",
    routine: "ask",
    stopped: "right_away",
    roundup: "1h",
    quiet_hours: "22:00-07:00",
    quiet_needs_you: true,
    decisions: "important",
    also_to: ["desk"],
    working_notes: "important",
  };
  let body: BossUpdates;
  let changes: Record<string, unknown>[];
  let refusal: string | null;
  let roundup: RoundupAsked;
  let route: boolean;
  let also: Record<string, unknown>;
  let busy: number;
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

  beforeEach(() => {
    body = {
      settings: SETTINGS,
      preset: "balanced",
      options: ["needs_you_off", "stopped", "working_notes", "very_quiet"],
      nextRoundup: "2026-12-16T16:00:00Z",
      held: { roundup: 3, kept: 2, needsYou: 1 },
      quietNow: false,
      store: "config",
    };
    changes = [];
    refusal = null;
    roundup = { asked: true };
    route = true;
    also = {};
    busy = 0;
    useBossUpdatesOf.setState({}, true);
    useChat.setState({ hubs: [HUB] });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL | string, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        if (!route) return json({ error: "Not Found" }, 404);
        if (url.pathname === PATH && method === "GET") return json(body);
        if (url.pathname === PATH && method === "PUT") {
          const change = JSON.parse(String(init!.body)) as Record<string, unknown>;
          changes.push(change);
          if (busy-- > 0) return json({ error: "unavailable" }, 503);
          if (refusal) return json({ error: "refused", said: refusal }, 400);
          const { preset, ...set } = change;
          const base = preset ? wireOf({ set: withPreset(readUpdates(body.settings).cadence, preset as PresetName) }) : {};
          body = { ...body, settings: { ...body.settings, ...base, ...set, ...also } };
          return json(body);
        }
        if (url.pathname === `${PATH}/roundup` && method === "POST") return json(roundup);
        return json({}, 404);
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const card = () => render(<UpdatesCard agent={BOSS} boss="local/desk" />);
  const settings = () => render(<UpdatesSettings agent={BOSS} boss="local/desk" />);

  it("says how it reports, when the next roundup comes and what it holds for it", async () => {
    card();
    expect((await screen.findByRole("radio", { name: "Balanced" })).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Very quiet" })).toBeTruthy();
    expect(screen.getByText(`Next roundup ${new Date("2026-12-16T16:00:00Z").toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`)).toBeTruthy();
    const held = screen.getByRole("region", { name: "Since the last roundup" });
    expect(held.textContent).toMatch(/3 held for it/);
    expect(held.textContent).toMatch(/2 kept for asking/);
    expect(held.textContent).toMatch(/1 needs you/);
    expect(screen.getByText("Working notes:")).toBeTruthy();
  });

  it("changes them through the hub, sending only the preset chosen", async () => {
    card();
    const first = await screen.findByRole("radio", { name: "Very quiet" });
    await act(async () => fireEvent.click(first));
    expect(changes).toEqual([{ preset: "very_quiet" }]);
    await vi.waitFor(() => expect(screen.getByRole("radio", { name: "Very quiet" }).getAttribute("aria-checked")).toBe("true"));
  });

  it("asks for a roundup now, and says when there's nothing new", async () => {
    card();
    const first = await screen.findByRole("button", { name: "Roundup now" });
    await act(async () => fireEvent.click(first));
    expect(await screen.findByText("It’s on its way.")).toBeTruthy();
    roundup = { nothing: "Nothing new since 12:00." };
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Roundup now" })));
    expect(await screen.findByText("Nothing new since 12:00.")).toBeTruthy();
  });

  it("offers the boss stopping, needs-you Off and the working notes, sending each change alone", async () => {
    settings();
    const first = await screen.findByRole("radio", { name: "Needs you: Off" });
    await act(async () => fireEvent.click(first));
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Boss stopped: In the roundup" })));
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: /^Off/ })));
    await vi.waitFor(() => expect(changes).toEqual([{ needs_you: "ask" }, { stopped: "roundup" }, { working_notes: "off" }]));
    expect((screen.getByRole("radio", { name: "Needs you: Off" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/cards wait in Needs you/)).toBeTruthy();
    expect(screen.getByRole("group", { name: "Working notes" })).toBeTruthy();
  });

  it("offers the working notes as tiles and the roundup as pills, one stop each in the tab order, moved with the arrow keys", async () => {
    settings();
    const notes = await screen.findByRole("radiogroup", { name: "Which working notes show" });
    const tiles = within(notes).getAllByRole("radio");
    expect(tiles.map((t) => t.querySelector(".upd-preset-name")?.textContent)).toEqual(["All", "Important only", "Off"]);
    expect(tiles.map((t) => t.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(tiles.filter((t) => t.tabIndex === 0)).toEqual([screen.getByRole("radio", { name: "Important only" })]);
    await act(async () => fireEvent.keyDown(screen.getByRole("radio", { name: "Important only" }), { key: "ArrowRight" }));
    const every = screen.getByRole("radiogroup", { name: "Roundup every" });
    expect(within(every).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Every 30 min", "Hourly", "Every 2 h", "At 9:00, 12:30 and 17:30", "Never"]);
    expect(within(every).getAllByRole("radio").filter((r) => r.tabIndex === 0)).toEqual([screen.getByRole("radio", { name: "Hourly" })]);
    await act(async () => fireEvent.keyDown(screen.getByRole("radio", { name: "Hourly" }), { key: "ArrowLeft" }));
    await vi.waitFor(() => expect(changes).toEqual([{ working_notes: "off" }, { roundup: "30m" }]));
    expect(screen.getByRole("radio", { name: "Off" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Every 30 min" }).getAttribute("aria-checked")).toBe("true");
  });

  it("says what the hub refuses, and shows again what stands", async () => {
    refusal = "Not changed: with no roundups, finished work would never be told.";
    settings();
    const first = await screen.findByRole("radio", { name: "Finished: Right away" });
    await act(async () => fireEvent.click(first));
    expect((await screen.findByRole("alert")).textContent).toBe(refusal);
    expect((screen.getByRole("radio", { name: "Finished: In the roundup" }) as HTMLInputElement).checked).toBe(true);
  });

  it("shows what the hub answered once the change lands, not what was asked", async () => {
    also = { roundup: "2h" };
    settings();
    const finished = await screen.findByRole("radio", { name: "Finished: Right away" });
    await act(async () => fireEvent.click(finished));
    await vi.waitFor(() => expect(screen.getByRole("radio", { name: "Every 2 h" }).getAttribute("aria-checked")).toBe("true"));
    expect((screen.getByRole("radio", { name: "Finished: Right away" }) as HTMLInputElement).checked).toBe(true);
    expect(changes).toEqual([{ finished: "right_away" }]);
  });

  it("asks once more when the hub can't just then, and says so if it still can't", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      busy = 1;
      settings();
      const finished = await screen.findByRole("radio", { name: "Finished: Right away" });
      await act(async () => fireEvent.click(finished));
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      await vi.waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved."));
      expect(changes).toEqual([{ finished: "right_away" }, { finished: "right_away" }]);
      busy = 2;
      await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Finished: In the roundup" })));
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/couldn’t do that just now/));
      expect((screen.getByRole("radio", { name: "Finished: Right away" }) as HTMLInputElement).checked).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves between the presets with the arrow keys, one stop in the tab order", async () => {
    card();
    const balanced = await screen.findByRole("radio", { name: "Balanced" });
    expect(screen.getAllByRole("radio").filter((r) => r.tabIndex === 0)).toEqual([balanced]);
    await act(async () => fireEvent.keyDown(balanced, { key: "ArrowRight" }));
    expect(changes).toEqual([{ preset: "roundups_only" }]);
  });

  it("shows a conversation boss's settings as its hub answers them, never that it oversees nothing over a value only its hub knows", async () => {
    body = { ...body, settings: { ...SETTINGS, finished: "right_away", roundup: "4h" } };
    settings();
    await screen.findByRole("radio", { name: "Finished: Right away" });
    expect((screen.getByRole("radio", { name: "Finished: Right away" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText(/isn’t overseeing anything/)).toBeNull();
  });

  it("offers only what its hub understands", async () => {
    body = { ...body, options: [] };
    settings();
    await screen.findByRole("radio", { name: "Balanced" });
    expect(screen.queryByRole("radio", { name: "Very quiet" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Needs you: Off" })).toBeNull();
    expect(screen.queryByRole("radio", { name: /^Boss stopped/ })).toBeNull();
    expect(screen.queryByRole("group", { name: "Working notes" })).toBeNull();
  });

  describe("its work channels", () => {
    const CHANNELS = { ...SETTINGS, pointers: "line", move: "propose", channels: "on", max_parallel: 3 };
    beforeEach(() => {
      body = { ...body, settings: CHANNELS, options: [...body.options, "channels"] };
    });
    const pills = (name: string) =>
      within(screen.getByRole("radiogroup", { name }))
        .getAllByRole("radio")
        .map((r) => `${r.textContent}${r.getAttribute("aria-checked") === "true" ? "*" : ""}`);

    it("offers the switch, what main shows, your words in main and how many at once, sending each change alone", async () => {
      settings();
      const on = await screen.findByRole("switch", { name: "A channel for each piece of work" });
      expect(on.getAttribute("aria-checked")).toBe("true");
      expect(screen.getByRole("group", { name: "Work channels" })).toBeTruthy();
      expect(pills("What the main chat shows of each update")).toEqual(["One line*", "Only what needs you", "Nothing"]);
      expect(pills("Channels working at once")).toEqual(["1", "2", "3*", "5", "8"]);
      await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Only what needs you" })));
      await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Move it for me" })));
      await act(async () => fireEvent.click(screen.getByRole("radio", { name: "5" })));
      await vi.waitFor(() => expect(changes).toEqual([{ pointers: "needs" }, { move: "auto" }, { max_parallel: 5 }]));
      await vi.waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved."));
      expect(pills("Channels working at once")).toEqual(["1", "2", "3", "5*", "8"]);
      expect(screen.getByRole("radio", { name: "Move it for me" }).getAttribute("aria-checked")).toBe("true");
    });

    it("turns them off, keeping only the switch and what off means", async () => {
      settings();
      const on = await screen.findByRole("switch", { name: "A channel for each piece of work" });
      await act(async () => fireEvent.click(on));
      await vi.waitFor(() => expect(changes).toEqual([{ channels: "off" }]));
      expect(screen.getByRole("switch", { name: "A channel for each piece of work" }).getAttribute("aria-checked")).toBe("false");
      expect(screen.queryByRole("radiogroup", { name: "Channels working at once" })).toBeNull();
      expect(screen.getByText(/Turning channels off: each channel finishes what it’s doing/)).toBeTruthy();
      await act(async () => fireEvent.click(screen.getByRole("switch", { name: "A channel for each piece of work" })));
      await vi.waitFor(() => expect(changes).toEqual([{ channels: "off" }, { channels: "on" }]));
      expect(await screen.findByRole("radiogroup", { name: "Channels working at once" })).toBeTruthy();
    });

    it("shows how many at once the hub keeps, though it isn't one offered", async () => {
      body = { ...body, settings: { ...CHANNELS, max_parallel: 4 } };
      settings();
      await screen.findByRole("switch", { name: "A channel for each piece of work" });
      expect(pills("Channels working at once")).toEqual(["1", "2", "3", "4*", "5", "8"]);
    });

    it("shows Very quiet as main showing only what needs you, as the hub sets it", async () => {
      card();
      const quiet = await screen.findByRole("radio", { name: "Very quiet" });
      await act(async () => fireEvent.click(quiet));
      expect(changes).toEqual([{ preset: "very_quiet" }]);
      await vi.waitFor(() => expect(screen.getByRole("radio", { name: "Very quiet" }).getAttribute("aria-checked")).toBe("true"));
      expect(body.settings.pointers).toBe("needs");
    });

    it("aren't offered by a hub that doesn't offer the switch", async () => {
      body = { ...body, options: body.options.filter((o) => o !== "channels") };
      settings();
      await screen.findByRole("radio", { name: "Balanced" });
      expect(screen.queryByRole("switch", { name: "A channel for each piece of work" })).toBeNull();
      expect(screen.queryByRole("group", { name: "Work channels" })).toBeNull();
    });
  });

  it("says when they are the person's own, over the boss's owner's", async () => {
    body = { ...body, store: "person" };
    settings();
    expect(await screen.findByText("Just for you; the boss’s defaults are its owner’s.")).toBeTruthy();
  });

  it("shows nothing on a hub older than them", async () => {
    route = false;
    const { container } = card();
    await vi.waitFor(() => expect(useBossUpdatesOf.getState()["local/desk"]).toBeNull());
    expect(container.textContent).toBe("");
    cleanup();
    expect(settings().container.textContent).toBe("");
  });
});
