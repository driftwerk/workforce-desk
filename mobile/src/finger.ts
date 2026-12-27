// Whose click it is: the finger that came down before it, on what and when,
// or no finger's at all. The page hears every touch once, before any button.

/** How long a button has to have stood still to take a tap: longer than the
 *  second tap of two comes after the first. */
const STILL_MS = 600;
/** The most one frame counts for: a frozen page draws none. */
const FRAME_MS = 100;
/** Events as late as each other by less than this are equally late. */
const LATE_MS = 50;
/** How long before it was heard an event may have been made, by a clock ahead
 *  of the page's: more than one is usually heard late by. */
const UNSURE_MS = 1_000;

/** A button as it stands: what it asks and where, and since when it has
 *  stood still, once it has. Another one each time it moves. */
export interface Stood {
  readonly at: string;
  /** How far its page can scroll. */
  end: number;
  still: number | null;
}

/** Calls `done` once the page has been drawn for as long as a button has to
 *  stand still. */
const onceDrawn = (done: () => void): void => {
  let [left, last] = [STILL_MS, performance.now()];
  const draw = (): void => {
    const now = performance.now();
    left -= Math.min(now - last, FRAME_MS);
    last = now;
    if (left > 0) requestAnimationFrame(draw);
    else done();
  };
  requestAnimationFrame(draw);
};

export const stands = (at: string, end: number): Stood => {
  const stood: Stood = { at, end, still: null };
  onceDrawn(() => (stood.still = performance.now()));
  return stood;
};

/** Tells when an event was made, by the page's clock. One the page heard late
 *  was made as long before, unless others over longer than a double tap were
 *  equally late: then it's their clock, which a phone that slept can have
 *  left behind. One heard sooner than that clock allows says it was put
 *  forward: to right, or to ahead of the page's. Then nothing tells how late
 *  one was, as the clock may have moved again: the first, and any as soon
 *  after it as a double tap, may be of any time, and later ones older than
 *  they say. */
const madeBy = (): ((e: Event) => number) => {
  let run = { since: 0, late: 0 };
  let behind = 0;
  let jumped = 0;
  return (e) => {
    const now = performance.now();
    const late = now - e.timeStamp;
    const wasAhead = behind <= -LATE_MS;
    if (Math.abs(late - run.late) >= LATE_MS) run = { since: now, late };
    if (now - run.since >= STILL_MS) behind = run.late;
    if (late < behind - LATE_MS) behind = Math.min(late, 0);
    if (behind > -LATE_MS) return e.timeStamp + behind;
    if (!wasAhead) jumped = now;
    return now - jumped < STILL_MS ? -Infinity : Math.min(e.timeStamp + behind, now - UNSURE_MS);
  };
};
const touchMade = madeBy();
const pressMade = madeBy();

const wasStill = (stood: Stood | undefined, made: number): stood is Stood => !!stood && stood.still !== null && stood.still <= made;

/** The answers on the screen, each with how to look where they stand. */
const boxes = new WeakMap<Element, (button: Element) => Stood | undefined>();
/** How the button `e` is on stands, if it's an answer. */
const under = (e: Event): Stood | undefined => {
  const button = e.target instanceof Element ? e.target.closest("button") : null;
  for (let box = button?.parentElement; box; box = box.parentElement) {
    const look = boxes.get(box);
    if (look) return look(button!);
  }
  return undefined;
};
/** A finger that came down, on a button or on its key, and on what, when
 *  that had stood still. */
interface Finger {
  readonly stood: Stood | null;
}
/** The one whose click may still come, and the one whose click is being heard. */
let finger: Finger | null = null;
let clicked: Finger | null = null;

const listenTo = <T extends keyof WindowEventMap>(type: T, heard: (e: WindowEventMap[T]) => void) => addEventListener(type, heard, true);

listenTo("pointerdown", (e) => {
  const made = touchMade(e);
  const stood = under(e);
  finger = { stood: e.isPrimary && wasStill(stood, made) ? stood : null };
});
// One lifted that isn't known was forgotten as something else was clicked.
const lift = (stood: Stood | null): void => {
  const up = { stood };
  finger = up;
  onceDrawn(() => finger === up && (finger = null));
};
listenTo("pointerup", () => lift(finger?.stood ?? null));
listenTo("pointercancel", () => lift(null));
// Enter clicks as it goes down, Space as it's let go.
listenTo("keydown", (e) => {
  const stood = e.key === "Enter" || e.key === " " ? under(e) : undefined;
  if (!stood) return;
  if (e.repeat) e.preventDefault();
  else finger = { stood: wasStill(stood, pressMade(e)) ? stood : null };
});
listenTo("keyup", (e) => {
  if (e.key === " " ? finger || under(e) : e.key === "Enter" && finger) lift(finger?.stood ?? null);
});
listenTo("click", () => {
  clicked = finger;
  finger = null;
});

/** Has the buttons in `box` tell where they stand by `look`. */
export const watch = (box: Element, look: (button: Element) => Stood | undefined): void => void boxes.set(box, look);

/** Whether `click` was meant for the button as it stands: its finger came
 *  down on just that once it had stood still, or it had none, as VoiceOver's
 *  and a keyboard's. */
export const isMeant = (click: Event, stood: Stood): boolean =>
  clicked ? clicked.stood === stood : wasStill(stood, pressMade(click));
