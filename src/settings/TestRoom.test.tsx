import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke, listen } from "../platform";
import type {
  Counted,
  PartHeard,
  RoomSummary,
  RoomVerdict,
  VoiceprintSummary,
} from "../voice/api";
import { refreshDevices } from "./Audio";
import { counted, percent } from "../voice/reading";
import { TestRoom, headline, inputNow } from "./TestRoom";
import { DEFAULT_AUDIO, useSettings } from "./store";

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  invoke: vi.fn(),
  listen: vi.fn(),
  saveSettings: vi.fn(() => Promise.resolve()),
}));

const MIC = { id: "mac", name: "MacBook Pro Microphone", isDefault: true };
const HEADSET = { id: "jabra", name: "Jabra Evolve2", isDefault: false };

const rate = (errors: number, trials: number, upper: number): Counted => ({
  errors,
  trials,
  upper,
});

const verdict = (over: Partial<RoomVerdict> = {}): RoomVerdict => ({
  passed: true,
  missed: rate(1, 142, 0.039),
  accepted: rate(0, 610, 0.006),
  missedShort: rate(0, 20, 0.12),
  acceptedShort: rate(0, 150, 0.02),
  roomVoices: 18,
  referenceVoices: 592,
  overlap: rate(3, 140, 0.05),
  roomLevel: -48,
  speechAboveRoom: 22,
  ...over,
});

const room = (device: string, over: Partial<RoomVerdict> = {}): RoomSummary => ({
  device,
  made: 1_765_000_000,
  verdict: verdict(over),
});

const print = (rooms: RoomSummary[]): VoiceprintSummary => ({
  made: 1_765_000_000,
  steps: [{ step: "quiet-close", device: MIC.name, seconds: 20 }],
  rooms,
});

let inputs = [MIC];
let part: { done: (p: PartHeard) => void; refuse: (why: string) => void } | null =
  null;
let finished: RoomSummary = room(MIC.name);

const calls = (cmd: string) =>
  vi.mocked(invoke).mock.calls.filter(([c]) => c === cmd);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  inputs = [MIC];
  useSettings.setState({ loaded: true, voice: true, audio: DEFAULT_AUDIO });
  vi.mocked(listen).mockImplementation((() =>
    Promise.resolve(() => {})) as typeof listen);
  vi.mocked(invoke).mockImplementation(((cmd: string) => {
    if (cmd === "voice_audio_devices")
      return Promise.resolve({ inputs, outputs: [] });
    if (cmd === "voice_audio_level") return Promise.resolve(0.03);
    if (cmd === "voice_room_part")
      return new Promise<PartHeard>((done, refuse) => (part = { done, refuse }));
    if (cmd === "voice_room_finish") return Promise.resolve(finished);
    return Promise.resolve(undefined);
  }) as typeof invoke);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.mocked(invoke).mockReset();
});

const show = async (p: VoiceprintSummary, onRoom = vi.fn()) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  refreshDevices();
  render(<TestRoom print={p} onRoom={onRoom} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return onRoom;
};

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });

const heard = async (p: PartHeard) => {
  await act(async () => part!.done(p));
  await settle();
};

const switchOf = () => screen.getByRole("switch", { name: "Only my voice" });

it("says rates the way the card shows them", () => {
  expect(percent(0)).toBe("0%");
  expect(percent(0.007)).toBe("0.7%");
  expect(percent(0.039)).toBe("3.9%");
  expect(percent(0.12)).toBe("12%");
  expect(counted(rate(1, 142, 0.039))).toBe(
    "1 of 142 (0.7%, could be up to 3.9%)",
  );
  expect(counted(rate(0, 0, 1))).toBe("nothing to measure");
  expect(inputNow([MIC, HEADSET], { id: "jabra", name: "Jabra Evolve2" })).toBe(
    HEADSET,
  );
  expect(inputNow([MIC, HEADSET], null)).toBe(MIC);
  expect(inputNow([], null)).toBeNull();
});

it("names what a failed test needs", () => {
  expect(headline(verdict())).toMatch(/^Your room passed/);
  expect(
    headline(verdict({ passed: false, missed: rate(0, 30, 0.09) })),
  ).toContain("only 30 stretches");
  expect(
    headline(verdict({ passed: false, missed: rate(5, 142, 0.08) })),
  ).toBe("Desk missed you too often to be sure in this room.");
  expect(
    headline(verdict({ passed: false, accepted: rate(9, 600, 0.03) })),
  ).toBe("Desk answered other people too often to be sure in this room.");
  expect(
    headline(
      verdict({
        passed: false,
        missed: rate(5, 142, 0.08),
        accepted: rate(9, 600, 0.03),
      }),
    ),
  ).toContain("missed you and answered other people");
});

it("keeps the switch off until this microphone's room has passed, saying why", async () => {
  await show(print([]));
  expect(screen.getByRole("button", { name: "Test my room" })).toBeTruthy();
  expect((switchOf() as HTMLButtonElement).disabled).toBe(true);
  expect(
    screen.getByText(/Desk turns this on only when it gets at least 99% right/)
      .textContent,
  ).toContain(`Test your room on ${MIC.name} first.`);
});

it("keeps the switch off when the test failed or was of another microphone", async () => {
  await show(
    print([
      room(MIC.name, { passed: false, missed: rate(6, 142, 0.08) }),
      room(HEADSET.name),
    ]),
  );
  expect((switchOf() as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/didn’t|too often/).textContent).toContain(
    "missed you too often",
  );
  expect(screen.getByRole("button", { name: "Test again" })).toBeTruthy();
});

it("shows a passed test's numbers and lets the switch turn on and off", async () => {
  await show(print([room(MIC.name)]));
  expect(screen.getByText(/Your room passed/)).toBeTruthy();
  expect(
    screen.getByText(/Missed you:/).parentElement!.textContent,
  ).toContain("1 of 142 (0.7%, could be up to 3.9%)");
  expect(
    screen.getByText(/Answered someone else:/).parentElement!.textContent,
  ).toContain("people in your room: 18, Desk’s reference voices: 592");
  expect(screen.getByText(/Missed you over other voices:/)).toBeTruthy();
  expect(screen.getByText(/Short commands, under a second/)).toBeTruthy();
  const s = switchOf() as HTMLButtonElement;
  expect(s.disabled).toBe(false);
  fireEvent.click(s);
  expect(useSettings.getState().audio.onlyMyVoice).toBe(true);
  fireEvent.click(switchOf());
  expect(useSettings.getState().audio.onlyMyVoice).toBe(false);
});

it("says so when nobody spoke while the room was heard", async () => {
  await show(print([room(MIC.name, { roomVoices: 0, referenceVoices: 557 })]));
  expect(
    screen.getByText(/Nobody spoke while Desk listened to the room/),
  ).toBeTruthy();
});

it("says when too few short commands were heard to be sure of them", async () => {
  await show(print([room(MIC.name, { missedShort: rate(0, 3, 0.5) })]));
  expect(screen.getByText(/too few commands under a second/)).toBeTruthy();
});

it("says what would help when a test failed, and turns on Push to talk only from there", async () => {
  await show(
    print([room(MIC.name, { passed: false, accepted: rate(9, 600, 0.03), roomLevel: -40 })]),
  );
  const tips = screen.getByRole("list", { name: "What would help" });
  expect(tips.textContent).toContain("Push to talk avoids that");
  expect(tips.textContent).toContain("built-in microphone in a loud room");
  fireEvent.click(screen.getByRole("button", { name: "Turn on Push to talk only" }));
  expect(useSettings.getState().audio.pushToTalkOnly).toBe(true);
  expect(screen.queryByRole("button", { name: "Turn on Push to talk only" })).toBeNull();
});

it("offers nothing to fix when the room passed", async () => {
  await show(print([room(MIC.name)]));
  expect(screen.queryByRole("list", { name: "What would help" })).toBeNull();
});

it("says Only my voice is paused when it is on for a microphone that hasn't passed", async () => {
  useSettings.setState({ audio: { ...DEFAULT_AUDIO, onlyMyVoice: true } });
  await show(print([room(HEADSET.name)]));
  expect(
    screen.getByRole("status").textContent,
  ).toBe(`Only my voice is paused: test your room with ${MIC.name}.`);
  expect((switchOf() as HTMLButtonElement).disabled).toBe(false);
});

it("records the room, then rounds of reading until enough, then measures", async () => {
  const onRoom = await show(print([]));
  finished = room(MIC.name);
  fireEvent.click(screen.getByRole("button", { name: "Test my room" }));
  expect(screen.getByText(/Say nothing for 30 seconds/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Record the room" }));
  await settle();
  expect(calls("voice_room_part")).toEqual([["voice_room_part", { part: "quiet" }]]);
  expect(screen.getByRole("progressbar", { name: "Recording" })).toBeTruthy();
  await heard({ trials: 0, roomVoices: 9, needed: 100 });
  expect(screen.getByText("Heard the room.")).toBeTruthy();
  expect(screen.getByText(/Read these aloud/, { selector: "b" })).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: "Measure my room" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Record a round" }));
  await settle();
  expect(calls("voice_room_part")[1]).toEqual(["voice_room_part", { part: "read" }]);
  await heard({ trials: 31, roomVoices: 9, needed: 100 });
  expect(
    screen.getByText("Heard you in 31 of the 100 stretches Desk needs."),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Read another round" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Measure my room" }).className,
  ).not.toContain("btn-signal");

  fireEvent.click(screen.getByRole("button", { name: "Read another round" }));
  await settle();
  await heard({ trials: 104, roomVoices: 9, needed: 100 });
  expect(
    screen.getByRole("button", { name: "Measure my room" }).className,
  ).toContain("btn-signal");
  fireEvent.click(screen.getByRole("button", { name: "Measure my room" }));
  await settle();
  expect(calls("voice_room_finish")).toHaveLength(1);
  expect(onRoom).toHaveBeenCalledWith(finished);
  expect(screen.getByRole("button", { name: "Test my room" })).toBeTruthy();
});

it("shows what a refused part needs, and Stop keeps what was heard", async () => {
  await show(print([]));
  fireEvent.click(screen.getByRole("button", { name: "Test my room" }));
  fireEvent.click(screen.getByRole("button", { name: "Record the room" }));
  await settle();
  await act(async () => part!.refuse("Desk spoke while it recorded."));
  await settle();
  expect(screen.getByText("Desk spoke while it recorded.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Record the room" }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(calls("voice_room_stop")).toHaveLength(1);
  await act(async () => part!.refuse("cancelled"));
  await settle();
  expect(screen.getByText(/Stopped\. Record the part again/)).toBeTruthy();
});

it("Cancel drops the test", async () => {
  await show(print([]));
  fireEvent.click(screen.getByRole("button", { name: "Test my room" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(calls("voice_room_cancel").length).toBeGreaterThan(0);
  expect(screen.getByRole("button", { name: "Test my room" })).toBeTruthy();
});
