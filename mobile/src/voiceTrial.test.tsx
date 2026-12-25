import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { StubNative } from "../dev/native";
import trialSource from "../trial/src/trial.rs?raw";
import notesSource from "../trial/src/notes.rs?raw";
import plugin from "../sound/ios/Sources/SoundPlugin.swift?raw";
import { CUT_SHORT, FINISHED, STOPPED, VoiceTrial } from "./screens/VoiceTrial";

const SPEED = "Speed\nEnd: finished\n";
const SOUND = "Sound\nEnd: finished\n";

let native: StubNative;
const press = (name: string): boolean => fireEvent.click(screen.getByRole("button", { name }));
const button = (name: string) => screen.queryByRole("button", { name });

beforeEach(() => {
  native = new StubNative().install();
});
afterEach(cleanup);

it("says how much it fetches before it fetches it", async () => {
  render(<VoiceTrial />);
  expect(await screen.findByText(/They are 1026 MB/)).toBeDefined();
  expect(button("Start the timing")).toBeNull();
  press("Fetch 1026 MB");
  await screen.findByText("Fetching the voice models");
  act(() => native.setTrial({ fetched: 400_000_000 }));
  expect(await screen.findByText(/400 MB of 1026 MB/)).toBeDefined();
  act(() => native.setTrial({ running: null, problem: "the network went away" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The network went away");
});

it("uses mobile data only once the person says so", async () => {
  native.overMobileData = true;
  render(<VoiceTrial />);
  await screen.findByRole("button", { name: "Fetch 1026 MB" });
  press("Fetch 1026 MB");
  await screen.findByText("You’re on mobile data");
  press("I’m on Wi-Fi now");
  await screen.findByText("You’re on mobile data");
  press("Use 1026 MB of mobile data");
  expect(await screen.findByText("Fetching the voice models")).toBeDefined();
});

it("asks for one step at a time, and ends with the results to send", async () => {
  native.setTrial({ missing: 0, holds: true });
  render(<VoiceTrial />);
  await screen.findByRole("button", { name: "Start the timing" });
  expect(button("Start the sound test")).toBeNull();
  press("Start the timing");
  await screen.findByText("Timing the voice models");
  expect(button("Remove the voice models")).toBeNull();
  act(() => native.setTrial({ running: null, speed: SPEED }));
  await screen.findByRole("button", { name: "Start the sound test" });
  act(() => native.setTrial({ sound: SOUND }));
  await screen.findByText("It’s over");
  expect(screen.getByText(/send them.*Then remove the voice models.*before the next update/)).toBeDefined();
  expect(document.querySelector("pre")!.textContent).toBe(`${SPEED}\n${SOUND}`);
  press("Copy the results");
  expect(await screen.findByRole("button", { name: "Copied. Now paste them into a message" })).toBeDefined();
});

it("says to play music and lock the phone only once the microphone works", async () => {
  native.setTrial({ missing: 0, speed: SPEED });
  render(<VoiceTrial />);
  await screen.findByRole("button", { name: "Start the sound test" });
  expect(screen.getByText(/nothing it hears is kept/)).toBeDefined();
  press("Start the sound test");
  expect(await screen.findByText(/allow the microphone/)).toBeDefined();
  expect(screen.queryByText(/lock the phone/)).toBeNull();
  act(() => native.setTrial({ minutesLeft: 15 }));
  const words = (await screen.findByText(/lock the phone/)).textContent!;
  expect(words).toContain("leave it nearby");
  expect(words.indexOf("music")).toBeLessThan(words.indexOf("lock"));
  expect(screen.getByText(/15 minutes left.*Say a few words now and then/)).toBeDefined();
  act(() => native.setTrial({ minutesLeft: 1 }));
  expect(await screen.findByText(/1 minute left/)).toBeDefined();
  press("Stop");
  expect(await screen.findByRole("button", { name: "Start the sound test" })).toBeDefined();
});

it("says where to allow a microphone that was refused, and lets it be tried again", async () => {
  const refused = plugin.match(/"(Desk isn't allowed to use the microphone[^"]*)"/)![1]!;
  expect(refused).toContain("Settings");
  native.setTrial({ missing: 0, speed: SPEED, sound: `Sound\nEnd: FAILED: ${refused}\n`, problem: refused });
  render(<VoiceTrial />);
  expect((await screen.findByRole("alert")).textContent).toBe(refused);
  expect(button("Open the iPhone’s Settings")).not.toBeNull();
  expect(button("Start the sound test")).not.toBeNull();
  press("Start the sound test");
  await waitFor(() => expect(button("Open the iPhone’s Settings")).toBeNull());
});

it("knows how a run ended by the words the trial keeps", () => {
  expect(trialSource).toContain(`"${FINISHED}"`);
  expect(trialSource).toContain(`"${STOPPED}"`);
  expect(notesSource).toContain(`"${CUT_SHORT}"`);
});

it("asks for the results of a sound test that iOS cut short before it offers another", async () => {
  native.setTrial({ missing: 0, speed: SPEED, sound: `${SOUND}\nSound\nEnd: ${CUT_SHORT}\n` });
  render(<VoiceTrial />);
  await screen.findByText("The sound test was cut short");
  expect(button("Do the sound test again")).toBeNull();
  expect(button("Start the sound test")).toBeNull();
  press("Copy the results");
  await screen.findByRole("button", { name: "Do the sound test again" });
  press("Do the sound test again");
  expect(await screen.findByText("Say a few words")).toBeDefined();
});

it("stays on timing when that was stopped, but not once it was done", async () => {
  const stopped = `Speed\nEnd: ${STOPPED}\n`;
  native.setTrial({ missing: 0, speed: stopped });
  render(<VoiceTrial />);
  expect(await screen.findByRole("button", { name: "Start the timing" })).toBeDefined();
  expect(button("Start the sound test")).toBeNull();
  act(() => native.setTrial({ speed: `${SPEED}\n${stopped}` }));
  expect(await screen.findByRole("button", { name: "Start the sound test" })).toBeDefined();
});

it("removes what there is, though only part was fetched", async () => {
  native.setTrial({ holds: false });
  render(<VoiceTrial />);
  await screen.findByRole("button", { name: "Fetch 1026 MB" });
  expect(button("Remove the voice models")).toBeNull();
  act(() => native.setTrial({ holds: true, speed: SPEED }));
  await screen.findByRole("button", { name: "Remove the voice models" });
  press("Remove the voice models");
  await waitFor(() => expect(button("Remove the voice models")).toBeNull());
  expect(button("Copy the results")).not.toBeNull();
});
