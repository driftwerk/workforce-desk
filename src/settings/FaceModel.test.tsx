import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chooseFaceModel } from "../face/api";
import { knownOf, USUAL, useFaceStore } from "../face/store";
import { useDesk } from "../hub/store";
import { FaceModel } from "./FaceModel";
import { useSettings } from "./store";

vi.mock("../face/api", () => ({ chooseFaceModel: vi.fn() }));
vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  saveSettings: vi.fn(() => Promise.resolve()),
}));

const kai = { key: "local/kai", name: "Kai" };
const known = (face: string) => knownOf(useFaceStore.getState().faces, face);

beforeEach(() => {
  vi.mocked(chooseFaceModel).mockReset();
  useSettings.setState({ loaded: true, talkingHead: true, talkingHeadModel: null, talkingHeadModels: {} });
  useFaceStore.setState({ faces: {} });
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
  expect(chooseFaceModel).toHaveBeenCalledWith(USUAL);
  expect(useSettings.getState().talkingHeadModel).toBe("Atlas.vrm");
  expect(screen.getByText("Atlas.vrm, a VRM model")).toBeTruthy();
  act(() => useFaceStore.setState({ faces: { [USUAL]: { chosen: 1, terms: "Atlas · by Someone · may be passed on", failure: null } } }));
  expect(screen.getByText("Atlas · by Someone · may be passed on")).toBeTruthy();

  fireEvent.click(screen.getByText("Use Desk’s drawing"));
  expect(useSettings.getState().talkingHeadModel).toBeNull();
  expect(known(USUAL)).toMatchObject({ chosen: 2, terms: null });
});

it("says why a model can't be shown, and tries again when it's chosen again", async () => {
  useSettings.setState({ talkingHeadModel: "Atlas.vrm" });
  useFaceStore.setState({ faces: { [USUAL]: { chosen: 1, terms: null, failure: "That file isn't a VRM model." } } });
  render(<FaceModel />);
  expect(screen.getByText("It can’t be shown, so Desk’s drawing is: That file isn't a VRM model.")).toBeTruthy();
  await choose("Atlas.vrm");
  expect(known(USUAL)).toMatchObject({ chosen: 2, failure: null });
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
  expect(known(USUAL).chosen).toBe(0);
  expect(fail).toHaveBeenCalledWith(new Error("The model is 300 MB: a face can be at most 256 MB."));
});

it("gives an agent a face of its own, leaving everyone else's, and takes it back to the usual one", async () => {
  useSettings.setState({ talkingHeadModel: "Atlas.vrm", talkingHeadModels: { "local/ada": "Ada.vrm" } });
  render(<FaceModel agent={kai} />);
  expect(screen.getByText("Kai’s face")).toBeTruthy();
  expect(screen.getByText("The usual face")).toBeTruthy();

  await choose("Kai.vrm");
  expect(chooseFaceModel).toHaveBeenCalledWith("local/kai");
  expect(useSettings.getState()).toMatchObject({ talkingHeadModel: "Atlas.vrm", talkingHeadModels: { "local/ada": "Ada.vrm", "local/kai": "Kai.vrm" } });
  expect(screen.getByText("Kai.vrm, a VRM model")).toBeTruthy();
  act(() => useFaceStore.setState({ faces: { "local/kai": { chosen: 1, terms: null, failure: "That file isn't a VRM model." } } }));
  expect(screen.getByText("It can’t be shown, so the usual face is: That file isn't a VRM model.")).toBeTruthy();

  fireEvent.click(screen.getByText("Use the usual face"));
  expect(useSettings.getState().talkingHeadModels).toEqual({ "local/ada": "Ada.vrm" });
  expect(known("local/kai")).toMatchObject({ chosen: 2, failure: null });
  expect(known(USUAL).chosen).toBe(0);
});
