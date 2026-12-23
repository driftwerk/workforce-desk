import { act, cleanup, render } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RESERVE_PX } from "../chat/activity";
import { useTurnSlot } from "./slot";

// A chat laid out as the webview would: each row as tall as it says, one
// under the other, the pane 800px tall and scrolled `scrolled` down.
const PANE_PX = 800;
let scrolled = 0;
let sightChanged: () => void = () => {};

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
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(layout);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("room-scroll") ? PANE_PX : 0;
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(on: () => void) {
        sightChanged = on;
      }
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

function Chat({ running, rows }: { running: boolean; rows: Row[] }) {
  const from = rows.findLast((r) => r.id.startsWith("u") || r.id.startsWith("k"))?.id ?? null;
  const slot = useTurnSlot(running, from);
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
    rerender(<Chat running rows={[{ id: "u1", h: 60 }, { id: "a1", h: 500 }]} />);
    expect(spacer()!.style.height).toBe("0px");
    expect(listHeight()).toBe(560);
  });

  it("stays while it's in sight after the turn, and lets go once it's out of sight", () => {
    const rows = [{ id: "u1", h: 60 }, { id: "a1", h: 120 }];
    const { rerender } = render(<Chat running rows={[{ id: "u1", h: 60 }, { id: "card", h: 420 }]} />);
    rerender(<Chat running={false} rows={rows} />);
    expect(spacer()!.style.height).toBe("300px");
    scrolled = 2_000;
    act(() => sightChanged());
    expect(spacer()).toBeNull();
    rerender(<Chat running={false} rows={rows} />);
    expect(spacer()).toBeNull();
  });

  it("lets go at once of a turn that ends out of sight", () => {
    const { rerender } = render(<Chat running rows={[{ id: "u1", h: 60 }, { id: "card", h: 420 }]} />);
    scrolled = 2_000;
    rerender(<Chat running={false} rows={[{ id: "u1", h: 60 }, { id: "a1", h: 120 }]} />);
    expect(spacer()).toBeNull();
  });

  it("starts again with the next turn", () => {
    const { rerender } = render(<Chat running rows={[{ id: "u1", h: 60 }, { id: "card", h: 420 }]} />);
    rerender(<Chat running={false} rows={[{ id: "u1", h: 60 }, { id: "a1", h: 120 }]} />);
    rerender(<Chat running rows={[{ id: "u1", h: 60 }, { id: "a1", h: 120 }, { id: "u2", h: 40 }]} />);
    expect(spacer()!.style.height).toBe(`${RESERVE_PX}px`);
  });

  it("holds through your message becoming the hub's copy under another id", () => {
    const { rerender } = render(<Chat running rows={[{ id: "u1", h: 60 }, { id: "card", h: 420 }]} />);
    rerender(<Chat running={false} rows={[{ id: "u1", h: 60 }, { id: "a1", h: 120 }]} />);
    expect(spacer()!.style.height).toBe("300px");
    rerender(<Chat running={false} rows={[{ id: "k1", h: 60 }, { id: "a1", h: 120 }]} />);
    expect(spacer()!.style.height).toBe("300px");
  });

  it("holds through a message you send into the turn as it runs", () => {
    const { rerender } = render(<Chat running rows={[{ id: "u1", h: 60 }, { id: "card", h: 420 }]} />);
    rerender(<Chat running rows={[{ id: "u1", h: 60 }, { id: "card", h: 420 }, { id: "u2", h: 40 }]} />);
    expect(listHeight()).toBe(60 + 420 + 40 + 420);
  });
});
