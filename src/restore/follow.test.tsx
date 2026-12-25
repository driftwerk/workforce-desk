import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RESERVE_PX } from "../chat/activity";
import { useFollowLatest, type Place } from "./follow";
import { useTurnSlot } from "./slot";

// A chat laid out as the webview would: each row as tall as it says, one
// under the other, in a pane 400px tall whose scrollTop the webview keeps
// between 0 and the end of its scrolling.
const PANE_PX = 400;
let paneHeight = PANE_PX;
let scrolled = 0;
// How far past the end the webview has the pane while it bounces.
let bounce = 0;

const heightOf = (el: Element): number =>
  el.classList.contains("turn-slot") ? Number.parseFloat((el as HTMLElement).style.height) || 0 : Number((el as HTMLElement).dataset.h ?? 0);
const list = () => document.querySelector<HTMLElement>(".list")!;
const pane = () => document.querySelector<HTMLElement>(".pane")!;
const listHeight = () => [...list().children].reduce((h, c) => h + heightOf(c), 0);
const maxTop = () => Math.max(0, listHeight() - paneHeight);
const fromEnd = () => maxTop() - scrolled;

const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

function layout(this: Element): DOMRect {
  if (this.classList.contains("pane")) return rect(0, paneHeight);
  if (this.classList.contains("list")) return rect(-scrolled, listHeight());
  const row = this.closest(".list > *") ?? this;
  const rows = [...list().children];
  const above = rows.slice(0, rows.indexOf(row)).reduce((h, c) => h + heightOf(c), 0);
  return rect(above - scrolled, heightOf(row));
}

// The ResizeObservers made, in the order they were: each called as the
// webview would once what it watches changes size.
let observers: (() => void)[] = [];
const resized = () => act(() => observers.forEach((o) => o()));

beforeEach(() => {
  scrolled = 0;
  bounce = 0;
  paneHeight = PANE_PX;
  observers = [];
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(layout);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("pane") ? paneHeight : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("pane") ? Math.max(listHeight(), paneHeight) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockImplementation(function (this: HTMLElement) {
    if (!this.classList.contains("pane")) return 0;
    scrolled = Math.min(scrolled, maxTop());
    return scrolled + bounce;
  });
  vi.spyOn(HTMLElement.prototype, "scrollTop", "set").mockImplementation(function (this: HTMLElement, v: number) {
    if (!this.classList.contains("pane")) return;
    bounce = 0;
    scrolled = Math.min(maxTop(), Math.max(0, v));
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(heard: () => void) {
        observers.push(heard);
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Row = { id: string; h: number };

function Chat({ rows, place, settled, live }: { rows: Row[]; place?: Place; settled?: boolean; live?: boolean }) {
  const stay = useFollowLatest({ place, settled, live });
  useLayoutEffect(() => stay.keep());
  return (
    <>
      <div ref={stay.pane} className="pane">
        <div ref={stay.list} className="list">
          {rows.map((r) => (
            <article key={r.id} data-message-id={r.id} data-h={r.h} />
          ))}
        </div>
      </div>
      {stay.away && (
        <button type="button" onClick={stay.toLatest}>
          Jump to latest
        </button>
      )}
    </>
  );
}

const rows = (n: number, h = 100): Row[] => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, h }));

/** What the webview does as the person scrolls by `by` with `how`. */
const scrollBy = (by: number, how: "wheel" | "touch" | "key" | "bar" = "wheel") => {
  const el = pane();
  if (how === "wheel") fireEvent.wheel(el, { deltaY: by });
  else if (how === "touch") fireEvent.touchStart(el);
  else if (how === "key") fireEvent.keyDown(el, { key: by < 0 ? "PageUp" : "PageDown" });
  else fireEvent.pointerDown(el);
  scrolled = Math.min(maxTop(), Math.max(0, scrolled + by));
  fireEvent.scroll(el);
  if (how === "touch") fireEvent.touchEnd(el);
  if (how === "bar") fireEvent.pointerUp(globalThis as unknown as Window);
};

/** A row growing by itself (an image loading, a chart drawing). */
const grow = (id: string, h: number) => {
  document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!.dataset.h = String(h);
  resized();
};

describe("following the latest", () => {
  it("opens at the latest", () => {
    render(<Chat rows={rows(10)} />);
    expect(fromEnd()).toBe(0);
  });

  it("stays at the latest as messages arrive", () => {
    const { rerender } = render(<Chat rows={rows(10)} />);
    rerender(<Chat rows={rows(12)} />);
    expect(fromEnd()).toBe(0);
  });

  it("stays pinned to a reply streaming in, word by word", () => {
    const { rerender } = render(<Chat rows={rows(5)} />);
    for (let h = 20; h <= 900; h += 40) rerender(<Chat rows={[...rows(5), { id: "a", h }]} />);
    expect(scrolled).toBe(500 + 900 - PANE_PX);
    expect(fromEnd()).toBe(0);
  });

  it("stays pinned as an image loads late, with no render", () => {
    render(<Chat rows={rows(6)} />);
    grow("m5", 700);
    expect(fromEnd()).toBe(0);
  });

  it("stays pinned as quick replies give way to a longer reply", () => {
    const { rerender } = render(<Chat rows={[...rows(6), { id: "quick", h: 300 }]} />);
    rerender(<Chat rows={[...rows(6), { id: "reply", h: 50 }]} />);
    fireEvent.scroll(pane());
    rerender(<Chat rows={[...rows(6), { id: "reply", h: 800 }]} />);
    expect(fromEnd()).toBe(0);
  });

  it("isn't let go by a scroll the content caused: the end drawing shorter, then growing before the scroll is heard", () => {
    const { rerender } = render(<Chat rows={[...rows(6), { id: "a", h: 400 }]} />);
    rerender(<Chat rows={[...rows(6), { id: "a", h: 100 }]} />);
    grow("a", 600);
    fireEvent.scroll(pane());
    rerender(<Chat rows={[...rows(6), { id: "a", h: 900 }]} />);
    expect(fromEnd()).toBe(0);
  });

  it("stays pinned as the window or the composer resizes the pane", () => {
    render(<Chat rows={rows(10)} />);
    paneHeight = 250;
    resized();
    expect(fromEnd()).toBe(0);
  });
});

describe("scrolling away", () => {
  it.each(["wheel", "touch", "key", "bar"] as const)("stops following once the person scrolls up (%s), and what grows doesn't move them", (how) => {
    const { rerender } = render(<Chat rows={[...rows(10), { id: "a", h: 100 }]} />);
    scrollBy(-300, how);
    const reading = () => document.querySelector<HTMLElement>('[data-message-id="m4"]')!.getBoundingClientRect().top;
    const was = reading();
    rerender(<Chat rows={[...rows(10), { id: "a", h: 900 }]} />);
    grow("m3", 300);
    expect(reading()).toBe(was);
    expect(fromEnd()).toBe(1_100);
  });

  it("leaves however near the end the person scrolls up from, and isn't pulled back by a reply streaming meanwhile", () => {
    const { rerender } = render(<Chat rows={[...rows(10), { id: "a", h: 100 }]} />);
    fireEvent.wheel(pane(), { deltaY: -30 });
    rerender(<Chat rows={[...rows(10), { id: "a", h: 140 }]} />);
    scrolled -= 30;
    fireEvent.scroll(pane());
    const at = scrolled;
    rerender(<Chat rows={[...rows(10), { id: "a", h: 400 }]} />);
    act(() => void vi.advanceTimersByTime(2_000));
    expect(scrolled).toBe(at);
  });

  it("leaves on a scroll up near the end that a render meets before it's heard", () => {
    const { rerender } = render(<Chat rows={[...rows(10), { id: "a", h: 100 }]} />);
    fireEvent.wheel(pane(), { deltaY: -30 });
    scrolled -= 30;
    rerender(<Chat rows={[...rows(10), { id: "a", h: 100 }]} />);
    fireEvent.scroll(pane());
    const at = scrolled;
    act(() => void vi.advanceTimersByTime(2_000));
    rerender(<Chat rows={[...rows(10), { id: "a", h: 400 }]} />);
    expect(scrolled).toBe(at);
  });

  it("keeps what's read in place as an earlier page lands mid-scroll, before the scroll is heard", () => {
    const older = rows(5).map((r) => ({ ...r, id: `p${r.id}` }));
    const { rerender } = render(<Chat rows={rows(10)} />);
    scrollBy(-450);
    const reading = () => document.querySelector<HTMLElement>('[data-message-id="m2"]')!.getBoundingClientRect().top;
    const was = reading();
    fireEvent.wheel(pane(), { deltaY: -50 });
    scrolled -= 50;
    rerender(<Chat rows={[...older, ...rows(10)]} />);
    fireEvent.scroll(pane());
    expect(reading()).toBe(was + 50);
    rerender(<Chat rows={[...older, ...rows(10)]} />);
    expect(reading()).toBe(was + 50);
  });

  it("counts a scroll not heard yet once, however often it's met", () => {
    const { rerender } = render(<Chat rows={rows(10)} />);
    scrollBy(-300);
    const reading = () => document.querySelector<HTMLElement>('[data-message-id="m4"]')!.getBoundingClientRect().top;
    const was = reading();
    fireEvent.wheel(pane(), { deltaY: -50 });
    scrolled -= 50;
    rerender(<Chat rows={rows(10)} />);
    resized();
    rerender(<Chat rows={rows(10)} />);
    fireEvent.scroll(pane());
    expect(reading()).toBe(was + 50);
  });

  it.each(["wheel", "press"] as const)("isn't let go by the end drawing shorter, then growing, with the person's hand just on it (%s)", (how) => {
    const { rerender } = render(<Chat rows={[...rows(6), { id: "a", h: 400 }]} />);
    if (how === "wheel") fireEvent.wheel(pane(), { deltaY: 40 });
    else fireEvent.pointerDown(document.querySelector('[data-message-id="m5"]')!);
    rerender(<Chat rows={[...rows(6), { id: "a", h: 300 }]} />);
    rerender(<Chat rows={[...rows(6), { id: "a", h: 900 }]} />);
    fireEvent.scroll(pane());
    fireEvent.pointerUp(globalThis as unknown as Window);
    act(() => void vi.advanceTimersByTime(2_000));
    rerender(<Chat rows={[...rows(6), { id: "a", h: 1_200 }]} />);
    expect(fromEnd()).toBe(0);
  });

  it("keeps following as a fling down bounces at the end while the reply grows", () => {
    const { rerender } = render(<Chat rows={[...rows(10), { id: "a", h: 100 }]} />);
    fireEvent.wheel(pane(), { deltaY: 200 });
    bounce = 20;
    fireEvent.scroll(pane());
    bounce = 12;
    rerender(<Chat rows={[...rows(10), { id: "a", h: 122 }]} />);
    fireEvent.scroll(pane());
    bounce = 0;
    act(() => void vi.advanceTimersByTime(2_000));
    rerender(<Chat rows={[...rows(10), { id: "a", h: 400 }]} />);
    expect(fromEnd()).toBe(0);
  });

  it("keeps following when a scroll down meets what grew at the end before either is heard", () => {
    const { rerender } = render(<Chat rows={[...rows(10), { id: "a", h: 100 }]} />);
    document.querySelector<HTMLElement>('[data-message-id="a"]')!.dataset.h = "400";
    fireEvent.wheel(pane(), { deltaY: 50 });
    scrolled += 50;
    rerender(<Chat rows={[...rows(10), { id: "a", h: 400 }]} />);
    fireEvent.scroll(pane());
    act(() => void vi.advanceTimersByTime(2_000));
    grow("a", 700);
    expect(fromEnd()).toBe(0);
  });

  it("forgets the kept place once it follows the latest again", () => {
    const save = vi.fn();
    const { rerender } = render(<Chat rows={rows(10)} place={{ anchor: null, save }} />);
    scrollBy(-100);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ id: "m5" }));
    paneHeight = 600;
    resized();
    rerender(<Chat rows={rows(14)} place={{ anchor: null, save }} />);
    expect(fromEnd()).toBe(0);
    expect(save).toHaveBeenLastCalledWith(null);
  });

  it("leaves on a slow scroll up, a few pixels at a time", () => {
    const { rerender } = render(<Chat rows={[...rows(10), { id: "a", h: 100 }]} />);
    for (let i = 0; i < 15; i++) scrollBy(-2);
    const at = scrolled;
    rerender(<Chat rows={[...rows(10), { id: "a", h: 500 }]} />);
    act(() => void vi.advanceTimersByTime(2_000));
    expect(scrolled).toBe(at);
    expect(fromEnd()).toBe(430);
  });

  it("hears the keys pressed with nothing focused, but not those typed in a field elsewhere", () => {
    render(
      <>
        <Chat rows={[...rows(10), { id: "a", h: 100 }]} />
        <textarea aria-label="Box" />
      </>,
    );
    // The reply grows before its observer is heard, then the keys scroll.
    const pageUp = (on: Element, h: number) => {
      fireEvent.keyDown(on, { key: "PageUp" });
      document.querySelector<HTMLElement>('[data-message-id="a"]')!.dataset.h = String(h);
      scrolled -= 300;
      fireEvent.scroll(pane());
    };
    pageUp(document.querySelector("textarea")!, 300);
    expect(fromEnd()).toBe(0);
    pageUp(document.body, 500);
    const at = scrolled;
    grow("a", 900);
    expect(scrolled).toBe(at);
    expect(fromEnd()).toBeGreaterThan(300);
  });

  it("lets go of the scrollbar once the pointer moves with no button down, though its release went unheard", () => {
    const { rerender } = render(<Chat rows={rows(10)} />);
    fireEvent.pointerDown(pane());
    fireEvent.pointerMove(globalThis as unknown as Window, { buttons: 0 });
    act(() => void vi.advanceTimersByTime(1_000));
    rerender(<Chat rows={rows(14)} />);
    expect(fromEnd()).toBe(0);
  });

  it("leaves for a selection dragged up past the pane's top as the reply grows", () => {
    const { rerender } = render(<Chat rows={[...rows(10), { id: "a", h: 100 }]} />);
    fireEvent.pointerDown(document.querySelector('[data-message-id="m9"]')!);
    rerender(<Chat rows={[...rows(10), { id: "a", h: 200 }]} />);
    expect(fromEnd()).toBe(0);
    document.querySelector<HTMLElement>('[data-message-id="a"]')!.dataset.h = "300";
    scrolled -= 100;
    fireEvent.scroll(pane());
    const at = scrolled;
    fireEvent.pointerUp(globalThis as unknown as Window);
    act(() => void vi.advanceTimersByTime(2_000));
    grow("a", 600);
    expect(scrolled).toBe(at);
  });

  it("follows again once a wheel up moved nothing", () => {
    const { rerender } = render(<Chat rows={[...rows(10), { id: "a", h: 100 }]} />);
    fireEvent.wheel(pane(), { deltaY: -30 });
    rerender(<Chat rows={[...rows(10), { id: "a", h: 300 }]} />);
    act(() => void vi.advanceTimersByTime(2_000));
    expect(fromEnd()).toBe(0);
  });

  it("follows again once the person scrolls back down to the end", () => {
    const { rerender } = render(<Chat rows={[...rows(10), { id: "a", h: 100 }]} />);
    scrollBy(-400);
    act(() => void vi.advanceTimersByTime(2_000));
    scrollBy(360);
    rerender(<Chat rows={[...rows(10), { id: "a", h: 600 }]} />);
    expect(fromEnd()).toBe(0);
  });

  it("shows the way to the latest while away, and goes there", () => {
    const { getByText, queryByText, rerender } = render(<Chat rows={rows(10)} />);
    expect(queryByText("Jump to latest")).toBeNull();
    scrollBy(-400);
    rerender(<Chat rows={rows(14)} />);
    fireEvent.click(getByText("Jump to latest"));
    expect(fromEnd()).toBe(0);
    rerender(<Chat rows={rows(16)} />);
    expect(fromEnd()).toBe(0);
    expect(queryByText("Jump to latest")).toBeNull();
  });

  it("is moved by a scroll Desk made itself only as Desk said", () => {
    const { rerender } = render(<Chat rows={rows(10)} />);
    scrolled = 100;
    fireEvent.scroll(pane());
    rerender(<Chat rows={rows(11)} />);
    expect(scrolled).toBe(100);
  });
});

describe("a field being filled in", () => {
  function Form({ n, fields }: { n: number; fields?: boolean }) {
    const stay = useFollowLatest({ fields });
    useLayoutEffect(() => stay.keep());
    return (
      <div ref={stay.pane} className="pane">
        <div ref={stay.list} className="list">
          {rows(n).map((r) => (
            <article key={r.id} data-message-id={r.id} data-h={r.h}>
              {r.id === "m5" && <input aria-label="City" />}
            </article>
          ))}
        </div>
      </div>
    );
  }

  it("isn't moved from on a phone", () => {
    const { getByLabelText, rerender } = render(<Form n={10} fields />);
    getByLabelText("City").focus();
    const at = scrolled;
    rerender(<Form n={13} fields />);
    expect(scrolled).toBe(at);
  });

  it("doesn't stop a computer's chat following", () => {
    const { getByLabelText, rerender } = render(<Form n={10} />);
    getByLabelText("City").focus();
    rerender(<Form n={13} />);
    expect(fromEnd()).toBe(0);
  });
});

describe("opening and sending", () => {
  it("jumps to the latest on sending, wherever the person was", () => {
    function Sending({ n }: { n: number }) {
      const stay = useFollowLatest();
      useLayoutEffect(() => (n > 10 ? stay.toLatest() : stay.keep()), [n]);
      return (
        <div ref={stay.pane} className="pane">
          <div ref={stay.list} className="list">
            {rows(n).map((r) => (
              <article key={r.id} data-message-id={r.id} data-h={r.h} />
            ))}
          </div>
        </div>
      );
    }
    const { rerender } = render(<Sending n={10} />);
    scrollBy(-500);
    rerender(<Sending n={11} />);
    expect(fromEnd()).toBe(0);
  });

  it("opens where the person had scrolled up to, once that message is shown", () => {
    const save = vi.fn();
    const place = { anchor: { id: "m4", offset: 0 }, save };
    const { rerender } = render(<Chat rows={[]} place={place} settled={false} />);
    rerender(<Chat rows={rows(10)} place={place} settled />);
    expect(scrolled).toBe(400);
    rerender(<Chat rows={rows(12)} place={place} settled />);
    expect(scrolled).toBe(400);
  });

  it("keeps a place restored at the end as what's below it draws late", () => {
    const save = vi.fn();
    const place = { anchor: { id: "m8", offset: 0 }, save };
    const { rerender } = render(<Chat rows={rows(10)} place={place} settled />);
    const reading = () => document.querySelector<HTMLElement>('[data-message-id="m8"]')!.getBoundingClientRect().top;
    grow("m9", 500);
    expect(reading()).toBe(0);
    expect(save).not.toHaveBeenCalledWith(null);
    rerender(<Chat rows={[...rows(10).slice(0, 9), { id: "m9", h: 500 }]} place={place} settled />);
    expect(reading()).toBe(0);
  });

  it("opens at the latest when the kept place is gone", () => {
    const place = { anchor: { id: "gone", offset: 0 }, save: vi.fn() };
    render(<Chat rows={rows(10)} place={place} settled />);
    expect(fromEnd()).toBe(0);
  });

  it("follows from a place held with nothing after it to scroll to", () => {
    const place = { anchor: { id: "m8", offset: 0 }, save: vi.fn() };
    const { rerender } = render(<Chat rows={rows(10)} place={place} settled />);
    expect(fromEnd()).toBe(0);
    rerender(<Chat rows={rows(13)} place={place} settled />);
    expect(fromEnd()).toBe(0);
  });

  it("keeps the place the person scrolled to once they settle there", () => {
    const save = vi.fn();
    render(<Chat rows={rows(10)} place={{ anchor: null, save }} />);
    scrollBy(-350);
    act(() => void vi.advanceTimersByTime(300));
    expect(save).toHaveBeenLastCalledWith({ id: "m2", offset: -50 });
  });

  it("doesn't follow the end of an older stretch", () => {
    const { rerender } = render(<Chat rows={rows(10)} live={false} />);
    const at = scrolled;
    rerender(<Chat rows={rows(14)} live={false} />);
    expect(scrolled).toBe(at);
  });
});

describe("a running turn's room", () => {
  function Turn({ rows, running }: { rows: Row[]; running: boolean }) {
    const stay = useFollowLatest();
    const slot = useTurnSlot(running, rows.findLast((r) => r.id.startsWith("u"))?.id ?? null, stay);
    useLayoutEffect(() => {
      slot.fit();
      stay.keep();
    });
    return (
      <div ref={stay.pane} className="pane">
        <div ref={slot.list} className="list">
          {rows.map((r) => (
            <article key={r.id} data-message-id={r.id} data-h={r.h} />
          ))}
          {slot.held && <div ref={slot.spacer} className="turn-slot" />}
        </div>
      </div>
    );
  }

  it("is followed as the reply outgrows it", () => {
    const before = [...rows(8), { id: "u1", h: 60 }];
    const { rerender } = render(<Turn running rows={before} />);
    expect(fromEnd()).toBe(0);
    rerender(<Turn running rows={[...before, { id: "a", h: RESERVE_PX - 40 }]} />);
    rerender(<Turn running rows={[...before, { id: "a", h: RESERVE_PX + 600 }]} />);
    expect(fromEnd()).toBe(0);
    grow("a", RESERVE_PX + 900);
    expect(fromEnd()).toBe(0);
  });

  it("grows below the person once they've scrolled up", () => {
    const before = [...rows(8), { id: "u1", h: 60 }];
    const { rerender } = render(<Turn running rows={[...before, { id: "a", h: 40 }]} />);
    scrollBy(-200);
    const at = scrolled;
    rerender(<Turn running rows={[...before, { id: "a", h: RESERVE_PX + 600 }]} />);
    expect(scrolled).toBe(at);
  });
});
