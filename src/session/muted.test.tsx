import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import type { Session } from "../hub/types";

// Turning a session's or a project's notifications off for a while (DW-1303).

const needs = vi.hoisted(() => ({ readAllNeeds: vi.fn(async () => undefined) }));
vi.mock("../needs/store", async (original) => ({ ...(await original<typeof import("../needs/store")>()), ...needs }));

const { useChat } = await import("../chat/store");
const { HubError } = await import("../hub/client");
const { useDesk } = await import("../hub/store");
const { levelOf, resetLevels, setLevel } = await import("../unread/prefs");
const { followSessionMutes, MUTES_FEATURE, muteSessions, untilWords } = await import("./muted");
const { MutedMark } = await import("./MutedMark");
const { sessionNotifications } = await import("./notifications");

const s = (id: string, more: Partial<Session> = {}) => ({ id, name: id, state: "idle", machine: "local", ...more }) as unknown as Session;
const mute = vi.fn(async (_of: unknown, _how: unknown): Promise<void> => undefined);
const fail = vi.fn();
const place = (session: string) => ({ kind: "session" as const, session });
const keeps = (features: string[]) =>
  useChat.setState({ hubs: [{ id: "local", label: "This Mac", local: true } as HubAccount], hubFeatures: { local: new Set(features) } });
const put = (...all: Session[]) => useDesk.setState({ sessions: Object.fromEntries(all.map((x) => [x.id, x])) });

type Entry = ReturnType<typeof sessionNotifications>;
const inside = (e: Entry): Entry[] => {
  if (e.kind !== "item" || !e.submenu) throw new Error("no submenu");
  return (typeof e.submenu === "function" ? e.submenu() : e.submenu) as Entry[];
};
const labels = (all: Entry[]) => all.flatMap((e) => (e.kind === "item" ? [e.label] : e.kind === "note" ? [`(${e.text})`] : []));
const pick = (all: Entry[], label: string) => {
  const e = all.find((x) => x.kind === "item" && x.label === label);
  if (e?.kind !== "item") throw new Error(`no ${label}`);
  e.onSelect?.();
};

beforeEach(() => {
  resetLevels();
  mute.mockReset().mockResolvedValue(undefined);
  fail.mockReset();
  needs.readAllNeeds.mockClear();
  useDesk.setState({ hub: { mute } as never, fail, sessions: {} });
  keeps([MUTES_FEATURE]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Notifications in a session's menu", () => {
  it("offers an hour, until tomorrow and until turned back on, for it and for its project", async () => {
    const all = inside(sessionNotifications([s("s1")]));
    expect(labels(all)).toEqual(["✓ On", "Off for 1 hour", "Off until tomorrow", "Off until I turn it back on", "Its whole project"]);
    pick(all, "Off for 1 hour");
    pick(all, "Off until tomorrow");
    pick(all, "Off until I turn it back on");
    const project = inside(all.find((e) => e.kind === "item" && e.label === "Its whole project")!);
    pick(project, "Off until tomorrow");
    await act(async () => {});
    expect(mute.mock.calls).toEqual([
      [{ session: "s1" }, "hour"],
      [{ session: "s1" }, "tomorrow"],
      [{ session: "s1" }, "always"],
      [{ project_of: "s1" }, "tomorrow"],
    ]);
    expect(levelOf(place("s1"))).toBe("mine");
  });

  it("says until when it is off", () => {
    put(s("s1", { muted: { by: "project" } }));
    expect(labels(inside(sessionNotifications([s("s1")]))).at(-1)).toBe("(Off with its project until you turn it back on.)");
  });

  it("with a hub that can't keep it, offers On and Off, kept on this computer", async () => {
    keeps([]);
    const all = inside(sessionNotifications([s("s1")]));
    expect(labels(all)).toEqual(["✓ On", "Off"]);
    pick(all, "Off");
    await act(async () => {});
    expect(mute).not.toHaveBeenCalled();
    expect(levelOf(place("s1"))).toBe("off");
  });

  it("keeps Off here for a machine whose hub has no such route, and says a time couldn't be kept", async () => {
    mute.mockRejectedValue(new HubError(404, "Not found"));
    await muteSessions([s("s1")], "always");
    expect([levelOf(place("s1")), fail.mock.calls.length]).toEqual(["off", 0]);
    await muteSessions([s("s2")], "hour");
    expect([levelOf(place("s2")), fail.mock.calls.length]).toEqual(["mine", 1]);
  });
});

describe("a session's own Off", () => {
  it("stays as it was when its whole project is muted or turned back on, and goes with a mute of its own", async () => {
    setLevel(place("s1"), "off");
    await muteSessions([s("s1")], "hour", true);
    expect(levelOf(place("s1"))).toBe("off");
    await muteSessions([s("s1")], "off", true);
    expect(levelOf(place("s1"))).toBe("off");
    await muteSessions([s("s1")], "hour");
    expect(levelOf(place("s1"))).toBe("mine");
    expect([mute.mock.calls.length, fail.mock.calls.length]).toEqual([3, 0]);
  });
});

describe("a muted session's mark", () => {
  it("shows while it is muted, goes as the mute runs out, and turns it back on in one click", async () => {
    vi.useFakeTimers();
    put(s("s1", { muted: { until: new Date(Date.now() + 60_000).toISOString(), by: "session" } }), s("s2"));
    render(
      <>
        <MutedMark session="s1" name="api" />
        <MutedMark session="s2" name="web" />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn api’s notifications back on" }));
    await act(async () => {});
    expect(mute.mock.calls).toEqual([[{ session: "s1" }, "off"]]);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(60_001));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("turns on one that only this computer had off, too", async () => {
    put(s("s1"));
    setLevel(place("s1"), "off");
    render(<MutedMark session="s1" name="api" />);
    await act(async () => void fireEvent.click(screen.getByRole("button")));
    expect(levelOf(place("s1"))).toBe("mine");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

it("reads Needs you again as a mute runs out", () => {
  vi.useFakeTimers();
  const stop = followSessionMutes();
  put(s("s1", { muted: { until: new Date(Date.now() + 60_000).toISOString(), by: "session" } }));
  vi.advanceTimersByTime(59_000);
  expect(needs.readAllNeeds).not.toHaveBeenCalled();
  vi.advanceTimersByTime(4_000);
  expect(needs.readAllNeeds).toHaveBeenCalledTimes(1);
  stop();
});

it("says when a mute ends, with the day when it isn't today", () => {
  const now = new Date(2026, 11, 29, 10, 0).getTime();
  expect(untilWords(null, now)).toBe("until you turn it back on");
  expect(untilWords(new Date(2026, 11, 29, 11, 0).getTime(), now)).toMatch(/^until \d/);
  expect(untilWords(new Date(2026, 11, 30, 8, 30).getTime(), now)).toMatch(/^until Wed /);
});
