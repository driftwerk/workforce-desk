import { cleanup, createEvent, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const FRAME = 20;

/** The page's clock, how far a touch's own is from it, and what is drawn next. */
let now: number;
let off: number;
let frames: (() => void)[];
let answered: string[];
let show: (asks: string, isThere?: boolean) => void;
/** How far down the page's answers are. */
let top: number;

const freeze = (ms: number): void => void (now += ms);
const pass = (ms: number): void => {
  for (let left = ms; left > 0; left -= FRAME) {
    freeze(FRAME);
    frames.splice(0).forEach((draw) => draw());
  }
};

const send = (type: "pointerDown" | "pointerUp" | "pointerCancel" | "click", on: Element, late = 0, isPrimary = true): void => {
  const event = createEvent[type](on, { isPrimary });
  Object.defineProperty(event, "timeStamp", { value: now + off - late });
  fireEvent(on, event);
};
const at = (id: string): Element => document.getElementById(id)!;
const down = (on = "allow", late = 0): void => send("pointerDown", at(on), late);
const up = (on = "allow", late = 0): void => {
  send("pointerUp", at(on), late);
  send("click", at("allow"), late);
};
const tap = (late = 0): void => {
  down("allow", late);
  up("allow", late);
};
const press = (): void => send("click", at("allow"));

beforeEach(async () => {
  vi.resetModules();
  [now, off, top, frames, answered] = [10_000, 0, 0, [], []];
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => frames.push(draw));
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    disconnect(): void {}
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, top, 100, 50));
  const { Still } = await import("./Still");
  const page = (asks: string, isThere: boolean) => (
    <main>
      <p id="gap">What waits</p>
      <Still asks="another" className="">
        <button id="another">Allow</button>
      </Still>
      {isThere && (
        <Still asks={asks} className="">
          <button id="allow" onClick={() => answered.push(asks)}>
            Allow
          </button>
        </Still>
      )}
    </main>
  );
  const shown = render(page("lint", false));
  show = (asks, isThere = true) => shown.rerender(page(asks, isThere));
  pass(1_000);
  show("lint");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What happens from the moment the button came, whether it's an answer, and
 *  how the next one is given. */
const ways: [way: string, isAnswer: boolean, happens: () => void, again?: () => void][] = [
  ["a finger down and up on it once it stood still", true, () => (pass(700), tap())],
  ["a finger down before it stood still, and up after", false, () => (pass(300), down(), pass(700), up())],
  ["a finger down on it before it asked something else", false, () => (pass(700), down(), show("deploy"), pass(900), up())],
  ["a finger down on it before it moved", false, () => (pass(700), down(), (top = 200), pass(900), up())],
  ["a finger down on another request, held", false, () => (pass(700), down("another"), pass(900), up())],
  ["a finger down on a gap, held", false, () => (pass(700), down("gap"), pass(900), up())],
  ["a finger down before it was there, held", false, () => (show("lint", false), down("gap"), show("lint"), pass(900), up())],
  ["a finger held on another request while something else is clicked", false, () => (pass(700), down("another"), send("click", at("gap")), pass(900), up())],
  ["a finger held on another request while this is pressed twice", true, () => (pass(700), down("another"), press(), expect(answered).toEqual([]), press())],
  ["a finger held on another request while this is pressed, and then lifted", false, () => (pass(700), down("another"), press(), pass(900), up())],
  ["VoiceOver after a finger whose lift was never heard", false, () => (pass(700), down("gap"), pass(900), press()), press],
  ["a finger held for long on what doesn’t change", true, () => (pass(700), down(), pass(5_000), up())],
  ["a tap made before it stood still and heard after", false, () => (pass(850), tap(800))],
  ["two taps made before it stood still, both heard as late after", false, () => (pass(850), tap(800), pass(200), tap(800))],
  ["a tap made once it stood still and heard late", true, () => (pass(1_500), tap(800))],
  ["a tap made too early, heard after the page froze", false, () => (pass(200), freeze(6_000), tap(5_900))],
  ["a tap made too early, and stamped as it’s heard after the page froze", false, () => (pass(200), freeze(6_000), tap())],
  ["a tap stamped as it’s heard, once the page froze and was drawn again", false, () => (pass(200), freeze(6_000), pass(FRAME), tap())],
  ["a tap made once it stood still, heard after the page froze", true, () => (pass(700), freeze(6_000), tap(5_900))],
  ["VoiceOver or a key, once it stood still", true, () => (pass(700), press())],
  ["VoiceOver or a key, before", false, () => (pass(300), press())],
  ["VoiceOver or a key, made before it stood still and heard after", false, () => (pass(850), send("click", at("allow"), 800))],
  ["a click after a touch that was cancelled", false, () => (pass(700), down(), send("pointerCancel", at("allow")), press())],
  ["VoiceOver a while after a touch that was cancelled", true, () => (pass(700), down(), send("pointerCancel", at("allow")), pass(700), press())],
  ["VoiceOver a while after a touch that clicked nothing", true, () => (pass(700), down("gap"), send("pointerUp", at("gap")), pass(700), press())],
  ["VoiceOver just after a tap on something else", true, () => (pass(700), down("gap"), send("pointerUp", at("gap")), send("click", at("gap")), press())],
  ["a second finger down meanwhile", false, () => (pass(700), down(), send("pointerDown", at("allow"), 0, false), up())],
  ...[-60_000, -4_000, 4_000, 60_000].flatMap((by): typeof ways => {
    const known = (): void => {
      show("lint", false);
      off = by;
      [0, 1].forEach(() => (down("gap"), send("pointerUp", at("gap")), send("click", at("gap")), pass(700)));
      show("lint");
    };
    return [
      [`a tap once it stood still, by a clock known to be ${by} ms off`, true, () => (known(), pass(700), tap())],
      [`a tap before, by a clock known to be ${by} ms off`, false, () => (known(), pass(300), tap())],
      [`a tap before, by a clock newly ${by} ms off`, false, () => ((off = by), pass(300), tap())],
      [`VoiceOver before, by a clock newly ${by} ms off`, false, () => ((off = by), pass(300), press()), press],
    ];
  }),
  ["a tap soon after it came, by a clock that just fell behind", false, () => ((off = -4_000), pass(700), tap())],
  ["a tap long after it came, by a clock that just fell behind", true, () => ((off = -4_000), pass(5_000), tap())],
];

describe("a click on an answer", () => {
  it.each(ways)("by %s: %s, and the next tap answers", (_way, isAnswer, happens, again = tap) => {
    happens();
    expect(answered).toHaveLength(isAnswer ? 1 : 0);
    pass(700);
    again();
    expect(answered).toHaveLength(isAnswer ? 2 : 1);
  });
});
