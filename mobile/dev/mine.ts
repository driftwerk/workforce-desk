import type { MyVoice, SpeechModels, TestPart } from "../src/native";
import { verdict } from "./data";
import { NOT_TAUGHT } from "./native";

const ago = (hours: number): number => Math.floor(Date.now() / 1000) - hours * 3_600;

const PASSED = { setup: { spot: "hand", route: "phone", mode: "standard" }, made: ago(26), verdict: verdict(0, 2) } as const;
const FAILED = { setup: { spot: "car", route: "bluetooth", mode: "without" }, made: ago(2), verdict: verdict(1, 14) } as const;
const MISSES = { setup: { spot: "table", route: "phone", mode: "voiceIsolation" }, made: ago(1), verdict: verdict(6, 11) } as const;

const TAUGHT: MyVoice = { ...NOT_TAUGHT, isWanted: true, taughtAt: ago(27) };
const TESTS: MyVoice = { ...TAUGHT, setups: [PASSED, FAILED, MISSES] };
const heard = (trials: number, next: TestPart) => ({ trials, more: Math.max(0, 100 - trials), next: trials < 100 ? next : null });
const testing = (parts: NonNullable<MyVoice["test"]>["parts"], trials: number, spot: MyVoice["spot"] = "hand"): MyVoice => ({
  ...TAUGHT,
  spot,
  test: { setup: { spot, route: "phone", mode: "standard" }, parts, heard: heard(trials, "read-over-music") },
});

interface State {
  mine: MyVoice;
  /** Where what tells voices apart stands; it is here if none is named. */
  step?: SpeechModels["step"];
  here?: number;
  /** What the page is asked for as it opens. */
  opens?: "teach" | "test";
  /** Why the next recording fails. */
  fails?: string;
}

/** What the page of the person's voice can show, by the name `?mine=` gives it
 *  in the dev page. */
export const MINE: Record<string, State> = {
  missing: { mine: NOT_TAUGHT, step: { type: "missing" } },
  fetching: { mine: NOT_TAUGHT, step: { type: "fetching" }, here: 41_300_000 },
  stopped: { mine: NOT_TAUGHT, step: { type: "stopped", why: { type: "refused" } }, here: 41_300_000 },
  notTaught: { mine: NOT_TAUGHT },
  locked: { mine: { ...NOT_TAUGHT, isRead: false } },
  lost: { mine: { ...NOT_TAUGHT, isLost: true } },
  teach: { mine: NOT_TAUGHT, opens: "teach" },
  recording: { mine: { ...NOT_TAUGHT, steps: ["quiet-close"], doing: { type: "recording", seconds: 25 } } },
  commands: { mine: { ...NOT_TAUGHT, steps: ["quiet-close", "quiet-far"] } },
  works: { mine: { ...NOT_TAUGHT, steps: ["quiet-close", "quiet-far"], doing: { type: "working" } } },
  tooQuiet: { mine: { ...NOT_TAUGHT, steps: ["quiet-close"] }, fails: "Your voice was hardly louder than the room. Hold the phone closer and read it again." },
  notAllowed: { mine: { ...NOT_TAUGHT, steps: ["quiet-close"] }, fails: "notAllowed" },
  taught: { mine: TAUGHT },
  test: { mine: TAUGHT, opens: "test" },
  testCar: { mine: { ...TAUGHT, spot: "car" }, opens: "test" },
  testMusic: { mine: testing(["quiet"], 0) },
  testRead: { mine: testing(["quiet", "quiet-over-music"], 0, "car") },
  testReading: { mine: { ...testing(["quiet", "quiet-over-music", "read"], 38), doing: { type: "recording", seconds: 90 } } },
  testMore: { mine: testing(["quiet", "quiet-over-music", "read", "read-over-music"], 71) },
  tested: { mine: testing(["quiet", "quiet-over-music", "read", "read-over-music"], 108) },
  tries: { mine: { ...testing(["quiet", "quiet-over-music", "read", "read-over-music"], 108), doing: { type: "working" } } },
  results: { mine: TESTS },
  loses: { mine: { ...TAUGHT, setups: [{ ...PASSED, verdict: verdict(0, 2, 7) }] } },
  isolates: { mine: { ...TESTS, mode: "standard", doing: { type: "choosing" } } },
  isolated: { mine: { ...TESTS, mode: "voiceIsolation" } },
  off: { mine: { ...TESTS, isWanted: false } },
  noModels: { mine: TESTS, step: { type: "missing" } },
};
