import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chooseFaceModel } from "../face/api";
import { useFaceStore } from "../face/store";
import { useDesk } from "../hub/store";
import { FaceModel } from "./FaceModel";
import { useSettings } from "./store";

vi.mock("../face/api", () => ({ chooseFaceModel: vi.fn() }));
vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  saveSettings: vi.fn(() => Promise.resolve()),
}));

beforeEach(() => {
  useSettings.setState({ loaded: true, talkingHead: true, talkingHeadModel: null });
  useFaceStore.setState({ chosen: 0, terms: null, failure: null });
});
afterEach(cleanup);

const choose = (name: string | null | Error) => {
  vi.mocked(chooseFaceModel).mockImplementationOnce(() => (name instanceof Error ? Promise.reject(name) : Promise.resolve(name)));
  return act(async () => fireEvent.click(screen.getByText("Choose a VRM model…")));
};

it("wears Desk's drawing until a VRM model is chosen, and goes back to it", async () => {
  render(<FaceModel />);
  expect(screen.getByText("Desk’s own drawing")).toBeTruthy();
  expect(screen.queryByText("Use Desk’s drawing")).toBeNull();

  await choose("Atlas.vrm");
  expect(useSettings.getState().talkingHeadModel).toBe("Atlas.vrm");
  expect(screen.getByText("Atlas.vrm, a VRM model")).toBeTruthy();
  act(() => useFaceStore.setState({ terms: "Atlas · by Someone · may be passed on" }));
  expect(screen.getByText("Atlas · by Someone · may be passed on")).toBeTruthy();

  fireEvent.click(screen.getByText("Use Desk’s drawing"));
  expect(useSettings.getState().talkingHeadModel).toBeNull();
  expect(useFaceStore.getState()).toMatchObject({ chosen: 2, terms: null });
});

it("says why a model can't be shown, and tries again when it's chosen again", async () => {
  useSettings.setState({ talkingHeadModel: "Atlas.vrm" });
  useFaceStore.setState({ chosen: 1, failure: "That file isn't a VRM model." });
  render(<FaceModel />);
  expect(screen.getByText("It can’t be shown, so Desk’s drawing is: That file isn't a VRM model.")).toBeTruthy();
  await choose("Atlas.vrm");
  expect(useFaceStore.getState()).toMatchObject({ chosen: 2, failure: null });
  expect(screen.queryByText(/It can’t be shown/)).toBeNull();
});

it("keeps the face it wears when choosing is cancelled or goes wrong", async () => {
  useSettings.setState({ talkingHeadModel: "Atlas.vrm" });
  const fail = vi.fn();
  useDesk.setState({ fail });
  render(<FaceModel />);
  await choose(null);
  await choose(new Error("The model is 300 MB: a face can be at most 256 MB."));
  expect(useSettings.getState().talkingHeadModel).toBe("Atlas.vrm");
  expect(useFaceStore.getState().chosen).toBe(0);
  expect(fail).toHaveBeenCalledWith(new Error("The model is 300 MB: a face can be at most 256 MB."));
});
