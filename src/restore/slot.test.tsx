import { act, cleanup, render } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RESERVE_PX } from "../chat/activity";
import { useTurnSlot } from "./slot";

// A chat laid out as the webview would: each row as tall as it says, one
// under the other, the pane 800px tall and scrolled `scrolled` down.
const PANE_PX = 800;
let scrolled = 0;

const heightOf = (el: Element): number =>
  el.classList.contains("turn-slot") ? Number.parseFloat((el as HTMLElement).style.height) || 0 : Number((el as HTMLElement).dataset.h ?? 0);

const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

function layout(this: Element): DOMRect {
  if (this.classList.contains("room-scroll")) return rect(0, PANE_PX);
  const row = this.closest(".room-msg, .turn-slot") ?? this;
  const list = row.parentElement!;
  if (this.classList.contains("dm-list")) return rect(-scrolled, [...this.children].reduce((h, c) => h + heightOf(c), 0));
  const above = [...list.children].slice(0, [...list.children].indexOf(row)).reduce((h, c) => h + heightOf(c), 0);
  return rect(above - scrolled, heightOf(row));
}

beforeEach(() => {
  scrolled = 0;
  left.mockClear();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(layout);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("room-scroll") ? PANE_PX : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("room-scroll") ? listHeight() : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("room-scroll") ? scrolled : 0;
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Row = { id: string; h: number };

const left = vi.fn();
const follower = { list: () => {}, leaveEnd: left };

function Chat({ running, rows }: { running: boolean; rows: Row[] }) {
  const from = rows.findLast((r) => r.id.startsWith("u") || r.id.startsWith("k"))?.id ?? null;
  const slot = useTurnSlot(running, from, follower);
  useLayoutEffect(() => slot.fit());
  return (
    <div className="room-scroll">
      <div ref={slot.list} className="dm-list">
        {rows.map((r) => (
          <div key={r.id} className="room-msg" data-h={r.h}>
            <article data-message-id={r.id} />
          </div>
        ))}
        {slot.held && <div ref={slot.spacer} className="turn-slot" />}
      </div>
    </div>
  );
}


const spacer = () => document.querySelector<HTMLElement>(".turn-slot");
const listHeight = () => document.querySelector(".dm-list")!.getBoundingClientRect().height;
const atEnd = () => (scrolled = Math.max(0, listHeight() - PANE_PX));
const scrollTo = (top: number) => {
  scrolled = top;
  act(() => void document.querySelector(".room-scroll")!.dispatchEvent(new Event("scroll")));
};
const earlier: Row = { id: "old", h: 2_000 };

describe("the room a turn holds", () => {
  it("is there as the turn starts, so its first words move nothing", () => {
    render(<Chat running rows={[{ id: "u1", h: 60 }]} />);
    expect(spacer()!.style.height).toBe(`${RESERVE_PX}px`);
  });

  it("never gets shorter while the turn runs: its card giving way to a shorter answer leaves the chat as tall", () => {
    const { rerender } = render(<Chat running rows={[{ id: "u1", h: 60 }, { id: "card", h: 420 }]} />);
    expect(spacer()!.style.height).toBe("0px");
    const tall = listHeight();
    rerender(<Chat running rows={[{ id: "u1", h: 60 }, { id: "a1", h: 120 }]} />);
    expect(spacer()!.style.height).toBe("300px");
    expect(listHeight()).toBe(tall);
  });

  it("grows below what you're reading once the turn outgrows it: the chat leaves its end", () => {
    const { rerender } = render(<Chat running rows={[earlier, { id: "u1", h: 60 }]} />);
    expect(left).not.toHaveBeenCalled();
    rerender(<Chat running rows={[earlier, { id: "u1", h: 60 }, { id: "a1", h: 100 }]} />);
    expect(left).not.toHaveBeenCalled();
    rerender(<Chat running rows={[earlier, { id: "u1", h: 60 }, { id: "a1", h: 500 }]} />);
    expect(left).toHaveBeenCalledTimes(1);
    expect(spacer()!.style.height).toBe("0px");
  });

  it("keeps what's under your message as it was when a row above it changes height", () => {
    const { rerender } = render(<Chat running rows={[earlier, { id: "u1", h: 60 }, { id: "a1", h: 100 }]} />);
    expect(spacer()!.style.height).toBe("60px");
    rerender(<Chat running rows={[{ ...earlier, h: 2_100 }, { id: "u1", h: 60 }, { id: "a1", h: 100 }]} />);
    expect(spacer()!.style.height).toBe("60px");
    rerender(<Chat running rows={[{ ...earlier, h: 1_900 }, { id: "u1", h: 60 }, { id: "a1", h: 100 }]} />);
    expect(spacer()!.style.height).toBe("60px");
    expect(left).not.toHaveBeenCalled();
  });

  it("doesn't leave the end for a message you send into the turn, and stays as tall through it", () => {
    const { rerender } = render(<Chat running rows={[{ id: "u1", h: 60 }, { id: "card", h: 420 }]} />);
    rerender(<Chat running rows={[{ id: "u1", h: 60 }, { id: "card", h: 420 }, { id: "u2", h: 40 }]} />);
    expect(left).not.toHaveBeenCalled();
    expect(listHeight()).toBe(60 + 420 + 40 + RESERVE_PX);
  });

  it("stays after the turn while letting go would move what's in sight, and lets go once it wouldn't", () => {
    const { rerender } = render(<Chat running rows={[earlier, { id: "u1", h: 60 }, { id: "card", h: 420 }]} />);
    atEnd();
    rerender(<Chat running={false} rows={[earlier, { id: "u1", h: 60 }, { id: "a1", h: 40 }]} />);
    expect(spacer()!.style.height).toBe("380px");
    scrollTo(scrolled - 100);
    expect(spacer()).not.toBeNull();
    scrollTo(scrolled - 300);
    expect(spacer()).toBeNull();
  });

  it("lets go at once where that moves nothing: a turn ending out of sight, or in a chat shorter than its pane", () => {
    const { rerender, unmount } = render(<Chat running rows={[earlier, { id: "u1", h: 60 }, { id: "card", h: 420 }]} />);
    rerender(<Chat running={false} rows={[earlier, { id: "u1", h: 60 }, { id: "a1", h: 120 }]} />);
    expect(spacer()).toBeNull();
    unmount();
    const short = render(<Chat running rows={[{ id: "u1", h: 60 }, { id: "card", h: 420 }]} />);
    short.rerender(<Chat running={false} rows={[{ id: "u1", h: 60 }, { id: "a1", h: 40 }]} />);
    expect(spacer()).toBeNull();
  });

  it("is taken up by what you write next, and a turn starting over it never shortens the chat", () => {
    const { rerender } = render(<Chat running rows={[earlier, { id: "u1", h: 60 }, { id: "card", h: 900 }]} />);
    atEnd();
    rerender(<Chat running={false} rows={[earlier, { id: "u1", h: 60 }, { id: "a1", h: 40 }]} />);
    const tall = listHeight();
    rerender(<Chat running={false} rows={[earlier, { id: "u1", h: 60 }, { id: "a1", h: 40 }, { id: "u2", h: 60 }]} />);
    expect(listHeight()).toBe(tall);
    rerender(<Chat running rows={[earlier, { id: "u1", h: 60 }, { id: "a1", h: 40 }, { id: "u2", h: 60 }]} />);
    expect(listHeight()).toBe(tall);
    expect(left).not.toHaveBeenCalled();
  });

  it("holds through your message becoming the hub's copy under another id", () => {
    const { rerender } = render(<Chat running rows={[earlier, { id: "u1", h: 60 }, { id: "card", h: 420 }]} />);
    atEnd();
    rerender(<Chat running={false} rows={[earlier, { id: "u1", h: 60 }, { id: "a1", h: 120 }]} />);
    expect(spacer()!.style.height).toBe("300px");
    rerender(<Chat running={false} rows={[earlier, { id: "k1", h: 60 }, { id: "a1", h: 120 }]} />);
    expect(spacer()!.style.height).toBe("300px");
  });
});
