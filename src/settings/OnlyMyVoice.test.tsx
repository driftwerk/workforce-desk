import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke, listen, openUrl } from "../platform";
import type { VoiceStatus, VoiceprintSummary } from "../voice/api";
import { refreshDevices } from "./Audio";
import {
  OnlyMyVoice,
  canFinish,
  enrolSteps,
  nextStep,
  taughtLine,
} from "./OnlyMyVoice";
import { DEFAULT_AUDIO, useSettings } from "./store";

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  invoke: vi.fn(),
  listen: vi.fn(),
  openUrl: vi.fn(),
  saveSettings: vi.fn(() => Promise.resolve()),
}));

const MIC = { id: "mac", name: "MacBook Pro Microphone", isDefault: true };
const HEADSET = { id: "jabra", name: "Jabra Evolve2", isDefault: false };

const PRINT: VoiceprintSummary = {
  made: 1_765_000_000,
  steps: [
    { step: "quiet-close", device: "MacBook Pro Microphone", seconds: 20.4 },
    { step: "quiet-far", device: "MacBook Pro Microphone", seconds: 19.6 },
    { step: "commands", device: "MacBook Pro Microphone", seconds: 12 },
    { step: "room-close", device: "MacBook Pro Microphone", seconds: 18 },
    { step: "room-far", device: "MacBook Pro Microphone", seconds: 17 },
    { step: "headset", device: "Jabra Evolve2", seconds: 21 },
  ],
  rooms: [],
};

let inputs = [MIC];
let saved: VoiceprintSummary | null = null;
let voiceState: ((s: VoiceStatus) => void) | null = null;
let prepared: () => void = () => {};
let recorded: {
  done: (s: number) => void;
  refuse: (why: string) => void;
} | null = null;

const record = async (outcome: number | string) => {
  fireEvent.click(
    screen.getByRole("button", { name: /^(Record|Read it again)$/ }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  if (typeof outcome === "number") recorded!.done(outcome);
  else recorded!.refuse(outcome);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

const calls = (cmd: string) =>
  vi.mocked(invoke).mock.calls.filter(([c]) => c === cmd);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  inputs = [MIC];
  saved = null;
  useSettings.setState({ loaded: true, voice: true, audio: DEFAULT_AUDIO });
  vi.mocked(listen).mockImplementation(((
    event: string,
    f: (e: { payload: VoiceStatus }) => void,
  ) => {
    if (event === "voice-state") voiceState = (s) => f({ payload: s });
    return Promise.resolve(() => {});
  }) as typeof listen);
  vi.mocked(invoke).mockImplementation(((cmd: string) => {
    if (cmd === "voice_audio_devices")
      return Promise.resolve({ inputs, outputs: [] });
    if (cmd === "voice_audio_level") return Promise.resolve(0.03);
    if (cmd === "voice_voiceprint") return Promise.resolve(saved);
    if (cmd === "voice_enrol_prepare")
      return new Promise<void>((done) => (prepared = done));
    if (cmd === "voice_enrol_step")
      return new Promise<number>(
        (done, refuse) => (recorded = { done, refuse }),
      );
    if (cmd === "voice_enrol_finish") return Promise.resolve(PRINT);
    return Promise.resolve(undefined);
  }) as typeof invoke);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.mocked(invoke).mockReset();
});

const show = async () => {
  // The device list is shared and read at most every few seconds.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  refreshDevices();
  render(<OnlyMyVoice />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

const teach = async () => {
  await show();
  fireEvent.click(
    screen.getByRole("button", { name: "Teach Desk your voice" }),
  );
};

const current = () =>
  screen
    .getByRole("list", { name: "Steps" })
    .querySelector('[aria-current="step"]')?.textContent;

it("offers to teach Desk the person's voice when it doesn't know it", async () => {
  await show();
  expect(screen.getByRole("region", { name: "Only my voice" })).toBeTruthy();
  expect(screen.getByText(/Desk can listen only to you/).textContent).toContain(
    "Your voice stays on this computer.",
  );
  expect(
    screen.getByRole("button", { name: "Teach Desk your voice" }).className,
  ).toContain("btn-signal");
});

it("fetches the model first, then records each step and goes on to the next", async () => {
  await teach();
  expect(current()).toBe("Quiet, close");
  expect(
    screen.getByText(/Somewhere quiet, close to the microphone/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  await act(async () => {
    voiceState!({ state: "downloading", model: "speaker", progress: 0.42 });
  });
  expect(screen.getByText("Fetching the voiceprint model… 42%")).toBeTruthy();
  await act(async () => prepared());
  expect(calls("voice_enrol_step")).toEqual([
    ["voice_enrol_step", { step: "quiet-close" }],
  ]);
  expect(screen.getByRole("progressbar", { name: "Recording" })).toBeTruthy();
  expect(screen.getByRole("meter", { name: "Microphone level" })).toBeTruthy();
  recorded!.done(18.2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByText("Kept: 18 seconds of your voice.")).toBeTruthy();
  expect(current()).toBe("Quiet, arm’s length");
  expect(
    screen.getByRole("list", { name: "Steps" }).querySelector("li.done")
      ?.textContent,
  ).toBe("Quiet, close (kept)");
  // The model is fetched once.
  await record(20);
  expect(calls("voice_enrol_prepare")).toHaveLength(1);
  expect(current()).toBe("Commands");
  expect(screen.getByText("What’s on my board today?")).toBeTruthy();
});

it("says what to do when a step isn't kept, and records it again", async () => {
  await teach();
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  await act(async () => prepared());
  const why =
    "Desk heard only 7 seconds of speech. Read the whole passage again, without long pauses.";
  recorded!.refuse(why);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByText(why).className).toContain("state-blocked");
  expect(current()).toBe("Quiet, close");
  await record(19);
  expect(calls("voice_enrol_step").map(([, a]) => a)).toEqual([
    { step: "quiet-close" },
    { step: "quiet-close" },
  ]);
  expect(current()).toBe("Quiet, arm’s length");
});

it("stops only the step being recorded, keeping the steps taken", async () => {
  await teach();
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  await act(async () => prepared());
  recorded!.done(18);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const cancels = calls("voice_enrol_cancel").length;
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(calls("voice_enrol_stop")).toHaveLength(1);
  expect(calls("voice_enrol_cancel").length).toBe(cancels);
  recorded!.refuse("cancelled");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByText("cancelled")).toBeNull();
  expect(
    screen.getByText("Stopped. Record the step again when you’re ready."),
  ).toBeTruthy();
  expect(current()).toBe("Quiet, arm’s length");
  expect(
    screen.getByRole("list", { name: "Steps" }).querySelector("li.done")
      ?.textContent,
  ).toBe("Quiet, close (kept)");
  expect(screen.getByRole("button", { name: "Record" })).toBeTruthy();
});

it("finishes only once the five steps a voiceprint needs are kept", async () => {
  await teach();
  const finish = () =>
    screen.getByRole("button", { name: "Finish" }) as HTMLButtonElement;
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  await act(async () => prepared());
  recorded!.done(18);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  for (let i = 0; i < 3; i++) {
    expect(finish().disabled).toBe(true);
    await record(18);
  }
  expect(finish().disabled).toBe(true);
  await record(18);
  expect(finish().disabled).toBe(false);
  await act(async () => {
    fireEvent.click(finish());
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(calls("voice_enrol_finish")).toHaveLength(1);
  expect(screen.getByText("Desk knows your voice")).toBeTruthy();
});

it("offers the headset's step only with another microphone, and lets it be skipped", async () => {
  await teach();
  expect(screen.queryByText("Headset")).toBeNull();
  cleanup();
  inputs = [MIC, HEADSET];
  await teach();
  expect(screen.getByText("Headset")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  await act(async () => prepared());
  recorded!.done(18);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  for (let i = 0; i < 4; i++) await record(18);
  expect(current()).toBe("Headset");
  expect(
    screen.getByText("Records from Same as system (MacBook Pro Microphone)."),
  ).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: "Finish" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  expect(screen.queryByText("Headset")).toBeNull();
  expect(screen.getByText("Every step is taken")).toBeTruthy();
});

it("says when Desk learned the voice, from how much speech, on which microphones", async () => {
  saved = PRINT;
  await show();
  const date = new Date(PRINT.made * 1000).toLocaleDateString();
  expect(
    screen.getByText(
      `Taught ${date}, from 108 seconds of speech on MacBook Pro Microphone and Jabra Evolve2.`,
    ),
  ).toBeTruthy();
});

it("teaches again with the old voiceprint kept until the new one is finished, and Cancel goes back to it", async () => {
  saved = PRINT;
  await show();
  fireEvent.click(screen.getByRole("button", { name: "Teach again" }));
  expect(current()).toBe("Quiet, close");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(calls("voice_voiceprint_forget")).toHaveLength(0);
  expect(screen.getByText("Desk knows your voice")).toBeTruthy();
});

it("forgets the voice only once confirmed", async () => {
  saved = PRINT;
  await show();
  fireEvent.click(screen.getByRole("button", { name: "Forget my voice" }));
  const confirm = screen.getByRole("alertdialog", {
    name: "Forget your voice",
  });
  expect(confirm.textContent).toContain(
    "Desk deletes the voiceprint and the recordings it was made from.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Keep" }));
  expect(calls("voice_voiceprint_forget")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Forget my voice" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Forget" }));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(calls("voice_voiceprint_forget")).toHaveLength(1);
  expect(
    screen.getByRole("button", { name: "Teach Desk your voice" }),
  ).toBeTruthy();
});

it("credits the voiceprint model under its licence", async () => {
  await show();
  fireEvent.click(screen.getByRole("button", { name: "CC BY 4.0" }));
  expect(
    screen.getByText(/WeSpeaker’s CAM\+\+, trained on VoxCeleb/),
  ).toBeTruthy();
  expect(openUrl).toHaveBeenCalledWith(
    "https://creativecommons.org/licenses/by/4.0/",
  );
});

it("says why what Desk knows of the voice can't be read", async () => {
  vi.mocked(invoke).mockImplementation(((cmd: string) =>
    cmd === "voice_voiceprint"
      ? Promise.reject("the voiceprint is unreadable")
      : Promise.resolve(undefined)) as typeof invoke);
  await show();
  expect(screen.getByText("the voiceprint is unreadable").className).toContain(
    "state-blocked",
  );
});

it("stops a recording and drops the steps when it's left mid-way", async () => {
  await teach();
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  const before = calls("voice_enrol_cancel").length;
  cleanup();
  expect(calls("voice_enrol_cancel").length).toBe(before + 1);
});

it("orders the steps, the headset's last and only with another microphone", () => {
  expect(enrolSteps(1)).toEqual([
    "quiet-close",
    "quiet-far",
    "commands",
    "room-close",
    "room-far",
  ]);
  expect(enrolSteps(2).at(-1)).toBe("headset");
  expect(enrolSteps(2, true)).not.toContain("headset");
  expect(nextStep(enrolSteps(2), { "quiet-close": 18, "quiet-far": 18 })).toBe(
    "commands",
  );
  expect(
    nextStep(enrolSteps(1), {
      "quiet-close": 1,
      "quiet-far": 1,
      commands: 1,
      "room-close": 1,
      "room-far": 1,
    }),
  ).toBeNull();
  expect(
    canFinish({
      "quiet-close": 1,
      "quiet-far": 1,
      commands: 1,
      "room-close": 1,
    }),
  ).toBe(false);
  expect(
    canFinish({
      "quiet-close": 1,
      "quiet-far": 1,
      commands: 1,
      "room-close": 1,
      "room-far": 1,
    }),
  ).toBe(true);
  expect(
    taughtLine({
      made: 0,
      steps: [{ step: "quiet-close", device: null, seconds: 18.6 }],
      rooms: [],
    }),
  ).toMatch(/from 19 seconds of speech\.$/);
});
