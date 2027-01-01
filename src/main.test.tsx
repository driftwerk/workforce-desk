import { act } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const started = vi.hoisted(() => [] as string[]);
const grid = vi.hoisted(() => ({ id: null as string | null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main", onFocusChanged: () => Promise.resolve(() => {}) }) }));
vi.mock("./shell/App", () => ({ App: () => null }));
vi.mock("./grids/GridWindow", () => ({ GridWindow: () => null }));
vi.mock("./shell/richHost", () => ({ DeskRichHost: () => null }));
vi.mock("./shell/host", async (actual) => ({ ...(await actual<typeof import("./shell/host")>()), loadHost: () => Promise.resolve() }));
vi.mock("./theme/boot", () => ({ paintSavedTheme: () => Promise.resolve() }));
vi.mock("./restore/boot", () => ({
  deskState: { register: (prefix: string) => void started.push(prefix), get: () => undefined },
  restoreBeforeRender: () => Promise.resolve(),
}));
vi.mock("./restore/drafts", async (actual) => ({ ...(await actual<typeof import("./restore/drafts")>()), keepFileDrafts: () => {} }));
vi.mock("./grids/windows", async (actual) => ({ ...(await actual<typeof import("./grids/windows")>()), detachedGrid: () => grid.id }));
vi.mock("./voice/choices", async (actual) => ({
  ...(await actual<typeof import("./voice/choices")>()),
  followVoiceChoices: () => void started.push("shown"),
  moveVoicesToHub: () => void started.push("moved"),
  followAgentConfigs: () => void started.push("told"),
}));
vi.mock("./voice/hearing", async (actual) => ({
  ...(await actual<typeof import("./voice/hearing")>()),
  shareHearing: () => void started.push("heard"),
}));

beforeEach(() => {
  started.length = 0;
  vi.resetModules();
  document.body.innerHTML = '<div id="root"></div>';
});

it.each([
  ["the main window shows how agents sound, hands it to the hub with what they're heard in and tells the agents", null, ["voice.", "shown", "moved", "heard", "told"]],
  ["a grid's own window only shows it", "g1", ["voice.", "shown"]],
])("%s", async (_, id, expected) => {
  grid.id = id;
  // Desk renders for real: act finishes React's work, effects too, before
  // the test ends, so none of it runs once the page is gone.
  await act(async () => {
    await import("./main");
    await vi.waitFor(() => expect(started).toContain("shown"));
  });
  expect(started.filter((s) => ["voice.", "shown", "moved", "heard", "told"].includes(s))).toEqual(expected);
});
