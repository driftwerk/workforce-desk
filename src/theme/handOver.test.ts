import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HubError } from "../hub/client";
import { useSettings } from "../settings/store";
import { DAY, HARBOUR, NIGHT } from "./builtin";
import { againMs, appearanceOf, SETTLED_MS, themeUnwanted, themeWanted, type Appearance } from "./handOver";
import { useThemeStore } from "./store";
import type { ThemeSpec } from "./tokens";

const asked = vi.hoisted(() => [] as { hub: string; method: string; path: string; body: unknown; answer: (e?: Error) => void }[]);
vi.mock("../hub/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hub/client")>()),
  hubCall: (hub: { id: string }, method: string, path: string, body: unknown) =>
    new Promise<void>((done, fail) => asked.push({ hub: hub.id, method, path, body, answer: (e) => (e ? fail(e) : done()) })),
}));

const HUB = { id: "local", url: "http://hub" };
const MOSS: ThemeSpec = { ...DAY, id: "moss", name: "Moss, for Acme", background: "#101812", signal: "#88CC66", text: "#EEF5EE", overrides: { muted: "#A0B0A0", shadow: "#00000059" } };
const theme = useThemeStore.getState();
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const answer = async (e?: Error) => {
  asked.at(-1)!.answer(e);
  await pass();
};
const chosen = () => asked.map((a) => (a.body as Appearance).chosen?.background ?? null);
const drag = (background: string) => theme.setCustom([{ ...MOSS, background }]);

beforeEach(() => {
  vi.useFakeTimers();
  asked.length = 0;
  useSettings.setState({ loaded: true });
  useThemeStore.setState({ choice: "system", custom: [], systemDark: true });
});
afterEach(async () => {
  themeUnwanted();
  for (const a of asked) a.answer();
  await pass();
  vi.useRealTimers();
});

it("says what a phone needs to look like Desk, and no more of a theme", () => {
  const said = (choice: string) => JSON.parse(JSON.stringify(appearanceOf(choice, [MOSS])));
  const night = { background: NIGHT.background, signal: NIGHT.signal, overrides: NIGHT.overrides };
  const day = { background: DAY.background, signal: DAY.signal, overrides: DAY.overrides };
  expect(said("system")).toEqual({ chosen: null, night, day });
  expect(said("night")).toEqual({ chosen: night, night, day });
  expect(said("harbour").chosen.background).toBe(HARBOUR.background);
  expect(said("moss")).toEqual({ chosen: { background: "#101812", signal: "#88CC66", text: "#EEF5EE", overrides: { muted: "#A0B0A0", shadow: "#00000059" } }, night, day });
  expect(said("deleted").chosen).toEqual(night);
});

it("hands the theme over when the hub's link opens, and at each change that shows on a phone", async () => {
  themeWanted(HUB);
  expect(asked).toMatchObject([{ hub: "local", method: "PUT", path: "/api/desk/appearance", body: { chosen: null } }]);
  await answer();
  theme.setSystemDark(false);
  theme.setPick("harbour");
  theme.setCustom([MOSS]);
  await pass(SETTLED_MS);
  expect(asked).toHaveLength(1);
  theme.setChoice("moss");
  await pass(SETTLED_MS);
  expect(chosen()).toEqual([null, "#101812"]);
});

it("hands over a dragged colour once it rests, though an earlier theme is still on its way", async () => {
  theme.setCustom([MOSS]);
  theme.setChoice("moss");
  themeWanted(HUB);
  for (let i = 10; i < 60; i++) {
    drag(`#1018${i}`);
    await pass(20);
    if (i === 30) await answer();
  }
  expect(asked).toHaveLength(1);
  await pass(SETTLED_MS);
  expect(chosen()).toEqual(["#101812", "#101859"]);
});

it("hands over one at a time, the latest last", async () => {
  themeWanted(HUB);
  for (const id of ["night", "harbour", "day"]) {
    theme.setChoice(id);
    await pass(SETTLED_MS);
  }
  expect(asked).toHaveLength(1);
  await answer();
  expect(chosen()).toEqual([null, DAY.background]);
  await answer();
  expect(asked).toHaveLength(2);
});

it("hands it over again to a hub that comes back, or to another account, never beside the one on its way", async () => {
  themeWanted(HUB);
  await answer();
  themeUnwanted();
  theme.setChoice("night");
  await pass(SETTLED_MS);
  expect(asked).toHaveLength(1);
  themeWanted(HUB);
  expect(chosen()).toEqual([null, NIGHT.background]);
  themeUnwanted();
  themeWanted({ ...HUB, id: "another" });
  expect(asked).toHaveLength(2);
  await answer(new Error("gone"));
  expect(asked.map((a) => a.hub)).toEqual(["local", "local", "another"]);
});

it("logs a refusal, and tries again only at the next change or connection", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  themeWanted(HUB);
  await answer(new HubError(400, "refused"));
  expect(warn).toHaveBeenCalledOnce();
  await pass(againMs(9));
  expect(asked).toHaveLength(1);
  theme.setChoice("day");
  await pass(SETTLED_MS);
  await answer(new HubError(403, "refused"));
  themeWanted(HUB);
  expect(chosen()).toEqual([null, DAY.background, DAY.background]);
  warn.mockRestore();
});

it("tries again, less and less often, what the hub couldn't take or never heard, until it takes it", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  themeWanted(HUB);
  for (const [times, e] of [new HubError(500, "no"), new Error("unreachable"), new HubError(503, "busy")].entries()) {
    await answer(e);
    await pass(againMs(times) - 1);
    expect(asked).toHaveLength(times + 1);
    await pass(1);
    expect(asked).toHaveLength(times + 2);
  }
  await answer();
  await pass(againMs(9));
  expect(asked).toHaveLength(4);
  theme.setChoice("night");
  await pass(SETTLED_MS);
  await answer(new HubError(500, "no"));
  await pass(againMs(0));
  expect(chosen()).toEqual([null, null, null, null, NIGHT.background, NIGHT.background]);
  warn.mockRestore();
});

it("hands over a newer theme in place of the one that failed, and nothing once the link is gone", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  themeWanted(HUB);
  theme.setChoice("night");
  await pass(SETTLED_MS);
  await answer(new HubError(500, "no"));
  expect(chosen()).toEqual([null, NIGHT.background]);
  await answer(new HubError(500, "no"));
  theme.setChoice("day");
  await pass(SETTLED_MS);
  expect(chosen()).toEqual([null, NIGHT.background, DAY.background]);
  await answer(new HubError(500, "no"));
  themeUnwanted();
  await pass(againMs(9));
  expect(asked).toHaveLength(3);
  themeWanted(HUB);
  themeUnwanted();
  await answer(new HubError(500, "no"));
  await pass(againMs(9));
  expect(asked).toHaveLength(4);
  warn.mockRestore();
});

it("waits until the person's choice is read", async () => {
  useSettings.setState({ loaded: false });
  themeWanted(HUB);
  await pass(SETTLED_MS);
  expect(asked).toEqual([]);
  theme.setChoice("night");
  useSettings.setState({ loaded: true });
  await pass(SETTLED_MS);
  expect(chosen()).toEqual([NIGHT.background]);
});
