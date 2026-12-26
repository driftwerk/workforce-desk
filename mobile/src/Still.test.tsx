import { cleanup, createEvent, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const FRAME = 20;

/** The page's clock, how far a touch's own is from it, and what is drawn next. */
let now: number;
let off: number;
let frames: (() => void)[];
let answered: string[];
let show: (asks: string, isThere?: boolean) => void;
/** How far down the page's answers are, how far it's scrolled, and can be. */
let [top, scrolled, end] = [0, 0, 0];

const freeze = (ms: number): void => void (now += ms);
const pass = (ms: number): void => {
  for (let left = ms; left > 0; left -= FRAME) {
    freeze(FRAME);
    frames.splice(0).forEach((draw) => draw());
  }
};

/** What watches the page, for what, and which parts of it each watches. */
let watchers: { of: "size" | "parts"; parts: Set<Element>; isOff: boolean; tell: () => void }[];
const watching = (of: "size" | "parts") =>
  class {
    private readonly own: (typeof watchers)[number];
    constructor(tell: () => void) {
      this.own = { of, parts: new Set(), isOff: false, tell };
      watchers.push(this.own);
    }
    observe(part: Element): void {
      this.own.parts.add(part);
    }
    disconnect(): void {
      this.own.isOff = true;
    }
  };
/** The `of` the page's `part` changed. */
const changed = (of: "size" | "parts", part: Element): void => watchers.filter((w) => !w.isOff && w.of === of && w.parts.has(part)).forEach((w) => w.tell());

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
const tapGap = (late = 0): void => {
  down("gap", late);
  send("pointerUp", at("gap"), late);
  send("click", at("gap"), late);
};
/** A key down on the button, and whether the page lets it do what it does. */
const keyDown = (key: string, repeat = false): boolean => fireEvent.keyDown(at("allow"), { key, repeat });
const keyUp = (key: string): void => {
  fireEvent.keyUp(at("allow"), { key });
  press();
};
const cover = (isCovered: boolean): void => {
  document.querySelector("main")!.toggleAttribute("inert", isCovered);
  show("lint");
};
const scrollTo = (to: number): void => {
  [scrolled, end] = [to, 100];
  show("lint");
};

beforeEach(async () => {
  vi.resetModules();
  [now, off, top, scrolled, end, frames, answered, watchers] = [10_000, 0, 0, 0, 0, [], [], []];
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(() => now + off);
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(() => scrolled);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => end);
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => frames.push(draw));
  vi.stubGlobal("ResizeObserver", watching("size"));
  vi.stubGlobal("MutationObserver", watching("parts"));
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

/** The clock jumps ahead, as one tap shows, before the button comes. */
const jumpAhead = (): void => {
  show("lint", false);
  off = 4_000;
  tapGap(800);
  show("lint");
};
/** The clock is `by` off, as taps show in time, before the button comes. */
const knownBy = (by: number): void => {
  show("lint", false);
  off = by;
  [0, 1].forEach(() => (tapGap(), pass(700)));
  show("lint");
};
/** The clock is a little ahead, as shows once one tap was heard late. */
const knownLittleAhead = (): void => {
  off = 40;
  tapGap(200);
  knownBy(40);
};
/** By a clock that is ahead, a tap may be a second older than it says. */
const later = (give: () => void) => (): void => {
  pass(1_000);
  give();
};

/** What happens from the moment the button came, whether it's an answer, and
 *  how the next one is given. */
const ways: [way: string, isAnswer: boolean, happens: () => void, again?: () => void][] = [
  ["a finger down and up on it once it stood still", true, () => (pass(700), tap())],
  ["a tap just before it stood still long enough", false, () => (pass(580), tap())],
  ["a finger down before it stood still, and up after", false, () => (pass(300), down(), pass(700), up())],
  ["a finger down on it before it asked something else", false, () => (pass(700), down(), show("deploy"), pass(900), up())],
  ["a finger down on it before it moved", false, () => (pass(700), down(), (top = 200), pass(900), up())],
  ["a finger down while it was elsewhere for a moment", false, () => (pass(700), (top = 200), down(), (top = 0), pass(700), up())],
  ["a tap once it stood still after the page changed size", true, () => (pass(700), (top = 200), changed("size", document.body), pass(700), tap())],
  ["a tap once it stood still after something came above it", true, () => (pass(700), (top = 200), changed("parts", document.documentElement), pass(700), tap())],
  ["a tap on one that stays where it is as the page scrolls", true, () => (at("allow").parentElement!.classList.add("foot"), show("lint"), (scrolled = 10), show("lint"), pass(700), (scrolled = 50), tap())],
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
  ["VoiceOver just after a tap on something else", true, () => (pass(700), tapGap(), press())],
  ["a finger still down as an earlier one is forgotten", true, () => (pass(700), down("gap"), send("pointerUp", at("gap")), pass(500), down(), pass(300), up())],
  ["Enter, once it stood still", true, () => (pass(700), keyDown("Enter"), press())],
  ["Space held for long on what doesn’t change", true, () => (pass(700), keyDown(" "), pass(900), keyDown(" ", true), keyUp(" "))],
  ["a key held down while it came to ask something else", false, () => (pass(700), keyDown(" "), show("deploy"), pass(900), keyUp(" "))],
  ["a key down before it stood still, and up after", false, () => (pass(300), keyDown(" "), pass(700), keyUp(" "))],
  ["a key held down while something else is clicked and it came to ask something else", false, () => (pass(700), keyDown(" "), tapGap(), show("deploy"), pass(900), keyUp(" "))],
  ["VoiceOver a while after a key let go elsewhere", true, () => (pass(700), keyDown(" "), fireEvent.keyUp(at("gap"), { key: " " }), show("deploy"), pass(700), press())],
  ["VoiceOver a while after an Enter that clicked nothing", true, () => (pass(700), keyDown("Enter"), fireEvent.keyUp(at("allow"), { key: "Enter" }), show("deploy"), pass(700), press())],
  ["VoiceOver just after an Enter that clicked", true, () => (pass(300), keyDown("Enter"), press(), fireEvent.keyUp(at("allow"), { key: "Enter" }), pass(320), press())],
  ["a held key’s repeats", false, () => (pass(300), keyDown("Enter"), press(), pass(700), keyDown("Enter", true) && press())],
  ["a tap just after what covered it went", false, () => (cover(true), pass(700), cover(false), pass(100), tap())],
  ["a tap at the page’s end just after that moved", false, () => (scrollTo(100), pass(700), (end = 160), tap())],
  ["a tap away from the page’s end just after that moved", true, () => (scrollTo(10), pass(700), (end = 160), tap())],
  ["a second finger down meanwhile", false, () => (pass(700), down(), send("pointerDown", at("allow"), 0, false), up())],
  ...[-60_000, -4_000, 4_000, 60_000].flatMap((by): typeof ways => {
    const [wait, again] = by > 0 ? [1_700, later] : [700, (give: () => void) => give];
    const known = (): void => knownBy(by);
    return [
      [`a tap once it stood still, by a clock known to be ${by} ms off`, true, () => (known(), pass(wait), tap())],
      [`a tap once it stood still, by a clock known to be ${by} ms off, after a press by one that isn’t`, true, () => {
        known();
        pass(wait);
        off = 0;
        send("click", at("another"));
        off = by;
        tap();
      }],
      [`a tap before, by a clock known to be ${by} ms off`, false, () => (known(), pass(300), tap()), again(tap)],
      [`a tap before, by a clock newly ${by} ms off`, false, () => ((off = by), pass(300), tap()), again(tap)],
      [`VoiceOver before, by a clock newly ${by} ms off`, false, () => ((off = by), pass(300), press()), again(press)],
    ];
  }),
  [
    "a tap made too early and heard late, by a clock that was behind and is right again",
    false,
    () => ((off = -4_000), tapGap(), pass(700), tapGap(), (off = 0), show("lint", false), show("lint"), pass(850), tapGap(), tap(800)),
  ],
  [
    "a first tap made too early and heard late, by a clock that was behind and is right again",
    false,
    () => ((off = -4_000), tapGap(), pass(700), tapGap(), (off = 0), show("lint", false), show("lint"), pass(850), tap(800)),
  ],
  [
    "a first tap made once it stood still and heard late, by a clock that was behind and is right again",
    true,
    () => ((off = -4_000), tapGap(), pass(700), tapGap(), (off = 0), show("lint", false), show("lint"), pass(1_500), tap(800)),
  ],
  ["a first tap made too early and heard late, by a clock that is newly ahead", false, () => ((off = 4_000), pass(850), tap(800)), later(tap)],
  ["two taps made too early and heard late, by a clock that is newly ahead", false, () => ((off = 4_000), pass(850), tap(800), pass(200), tap(700))],
  ["a first tap once it stood still, by a clock that is newly ahead", false, () => ((off = 4_000), pass(700), tap()), later(tap)],
  ["a second tap made too early and as late, by a clock that jumped ahead", false, () => (jumpAhead(), pass(850), tap(800)), later(tap)],
  ["a second tap made too early and less late, by a clock that jumped ahead", false, () => (jumpAhead(), pass(850), tap(700)), later(tap)],
  ["a tap made too early and heard late, by a clock that jumped ahead twice", false, () => (jumpAhead(), (off = 8_000), pass(850), tap(800)), later(tap)],
  [
    "a tap made too early and heard late, by a clock that jumped ahead twice with a quick burst between",
    false,
    () => (jumpAhead(), pass(100), tapGap(), (off = 8_000), show("lint", false), show("lint"), pass(850), tap(800)),
    later(tap),
  ],
  ["a first tap heard long after it was made, by a clock that is newly ahead", false, () => ((off = 60_000), pass(3_000), tap(2_800))],
  ["a tap made too early and heard two seconds late, by a clock known to be ahead", false, () => (knownBy(4_000), pass(2_500), tap(2_000))],
  ["a tap once it stood still, by a clock that was ahead and is right again", false, () => (knownBy(4_000), (off = 0), pass(1_700), tap())],
  ["two taps made too early and heard long after, by a clock that is newly ahead", false, () => ((off = 60_000), pass(3_000), tap(2_800), pass(200), tap(2_800))],
  ["a tap once it stood still, by a clock known to be a little ahead", true, () => (knownLittleAhead(), pass(700), tap())],
  ["a tap once it stood still, by a clock known to be behind and now a little less", true, () => (knownBy(-4_000), (off = -3_980), pass(700), tap())],
  ["a first tap heard long after it was made, by a clock that was a little ahead and jumped", false, () => (knownLittleAhead(), (off = 60_000), pass(3_000), tap(2_800))],
  ["a tap on what stood still for less than a second more, by a clock known to be ahead", false, () => (jumpAhead(), pass(1_500), tap())],
  ["a tap soon after it came, by a clock that just fell behind", false, () => ((off = -4_000), pass(700), tap())],
  ["a tap long after it came, by a clock that just fell behind", true, () => ((off = -4_000), pass(5_000), tap())],
];

describe("a click on an answer", () => {
  it.each([20, 100, 1_000])("is taken each time by a clock that moves %i ms ahead between taps, once it’s known to be ahead", (by) => {
    jumpAhead();
    pass(1_700);
    for (const taken of Array.from({ length: 10 }, (_, i) => i + 1)) {
      off += by;
      tap();
      expect(answered).toHaveLength(taken);
      pass(700);
    }
  });

  it("is watched for no longer than the answer is there", () => {
    const before = watchers.filter((w) => !w.isOff).length;
    show("lint", false);
    expect(watchers.filter((w) => !w.isOff)).toHaveLength(before - 2);
  });

  it.each(ways)("by %s: %s, and the next tap answers", (_way, isAnswer, happens, again = tap) => {
    happens();
    expect(answered).toHaveLength(isAnswer ? 1 : 0);
    pass(700);
    again();
    expect(answered).toHaveLength(isAnswer ? 2 : 1);
  });
});
