import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FaceModel } from "./FaceModel";
import { pickModelFile } from "./files";
import { useSettings } from "./store";

vi.mock("./files", () => ({ pickModelFile: vi.fn() }));
vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  saveSettings: vi.fn(() => Promise.resolve()),
}));

beforeEach(() => useSettings.setState({ loaded: true, talkingHead: true, talkingHeadModel: null }));
afterEach(cleanup);

it("wears Desk's drawing until a VRM model is chosen, and goes back to it", async () => {
  render(<FaceModel />);
  expect(screen.getByText("Desk’s own drawing")).toBeTruthy();
  expect(screen.queryByText("Use Desk’s drawing")).toBeNull();

  vi.mocked(pickModelFile).mockResolvedValueOnce("/Users/someone/Models/Atlas.vrm");
  await act(async () => fireEvent.click(screen.getByText("Choose a VRM model…")));
  expect(useSettings.getState().talkingHeadModel).toBe("/Users/someone/Models/Atlas.vrm");
  expect(screen.getByText("Atlas.vrm, a VRM model")).toBeTruthy();

  fireEvent.click(screen.getByText("Use Desk’s drawing"));
  expect(useSettings.getState().talkingHeadModel).toBeNull();
});

it("keeps the face it wears when choosing is cancelled", async () => {
  useSettings.setState({ talkingHeadModel: "/Models/Atlas.vrm" });
  render(<FaceModel />);
  vi.mocked(pickModelFile).mockResolvedValueOnce(null);
  await act(async () => fireEvent.click(screen.getByText("Choose a VRM model…")));
  expect(useSettings.getState().talkingHeadModel).toBe("/Models/Atlas.vrm");
});
