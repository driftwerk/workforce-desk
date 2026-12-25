import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { StubNative } from "../dev/native";
import { VoiceTrial } from "./screens/VoiceTrial";

let native: StubNative;
const press = (name: string): boolean => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  native = new StubNative().install();
});
afterEach(cleanup);

it("says how much it fetches before it fetches it", async () => {
  render(<VoiceTrial />);
  expect(await screen.findByText("The voice models are 1026 MB to fetch")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Time the models" })).toBeNull();
  press("Fetch 1026 MB");
  await screen.findByText(/Leave Desk open/);
  act(() => native.setTrial({ fetched: 400_000_000 }));
  expect(await screen.findByText(/400 MB of 1026 MB/)).toBeDefined();
  act(() => native.setTrial({ running: null, problem: "the network went away" }));
  expect((await screen.findByRole("alert")).textContent).toBe("the network went away");
});

it("measures one thing at a time, and shows what was found with a way to copy it", async () => {
  native.setTrial({ missing: 0 });
  render(<VoiceTrial />);
  await screen.findByRole("button", { name: "Time the models" });
  press("Start the sound test");
  expect(await screen.findByText(/Now lock the phone/)).toBeDefined();
  expect(screen.queryByRole("button", { name: "Time the models" })).toBeNull();
  press("Stop");
  await screen.findByRole("button", { name: "Time the models" });
  act(() => native.setTrial({ speed: "Load: 1 ms\n", sound: "3 gaps\n" }));
  await waitFor(() => expect(document.querySelector("pre")!.textContent).toBe("Load: 1 ms\n\n3 gaps\n"));
  press("Copy");
  expect(await screen.findByRole("button", { name: "Copied" })).toBeDefined();
  press("Remove the voice models");
  expect(await screen.findByText("The voice models are 1026 MB to fetch")).toBeDefined();
});
