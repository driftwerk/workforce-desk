import { afterEach, describe, expect, it, vi } from "vitest";
import { agentsLine, iconMark, OVERLAY_PX, overlayFor } from "./icon";

/** A canvas that records what's drawn and answers blank pixels. */
const canvas = () => {
  const drawn: string[] = [];
  const g = {
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    arc: (_x: number, _y: number, r: number) => drawn.push(`circle ${r}`),
    fill: vi.fn(),
    fillText: (t: string) => drawn.push(`text ${t}`),
    getImageData: () => ({ data: new Uint8ClampedArray(OVERLAY_PX * OVERLAY_PX * 4) }),
    set fillStyle(v: string) {
      drawn.push(`fill ${v}`);
    },
    set font(_v: string) {},
    set textAlign(_v: string) {},
    set textBaseline(_v: string) {},
  };
  return { el: { width: 0, height: 0, getContext: () => g } as unknown as HTMLCanvasElement, drawn };
};

afterEach(() => vi.restoreAllMocks());

const IDLE = { needsYou: 0, stuck: 0, working: 0 };

describe("the app's mark", () => {
  it("counts what's for you first, then agents stuck or waiting on you, then agents at work, then a dot", () => {
    const agents = { needsYou: 1, stuck: 2, working: 3 };
    expect(iconMark({ count: 4, dot: false }, agents)).toEqual({ text: "4", tone: "signal" });
    expect(iconMark({ count: 120, dot: false }, IDLE)).toEqual({ text: "99+", tone: "signal" });
    expect(iconMark({ count: 0, dot: true }, agents)).toEqual({ text: "!3", tone: "blocked" });
    expect(iconMark({ count: 0, dot: true }, { ...IDLE, working: 3 })).toEqual({ text: "▸3", tone: "working" });
    expect(iconMark({ count: 0, dot: true }, IDLE)).toEqual({ text: null, tone: "signal" });
    expect(iconMark({ count: 0, dot: false }, IDLE)).toBeNull();
  });

  it("says in the title what the agents are doing", () => {
    expect(agentsLine({ needsYou: 1, stuck: 2, working: 3 })).toBe("1 needs you · 2 stuck · 3 working");
    expect(agentsLine({ ...IDLE, needsYou: 2, working: 1 })).toBe("2 need you · 1 working");
    expect(agentsLine(IDLE)).toBeNull();
  });

  it("draws Windows' overlay for a mark's text or a dot, and none for nothing", () => {
    expect(overlayFor(null, "#D4FF3A", "#161A05", canvas().el)).toBeNull();
    for (const text of ["7", "99+", "!2"]) {
      const c = canvas();
      expect(overlayFor({ text, tone: "signal" }, "#D4FF3A", "#161A05", c.el)).toHaveLength(OVERLAY_PX * OVERLAY_PX * 4);
      // The text is in the theme's ink on its fill, not white (1.2:1 on Night's lime).
      expect(c.drawn).toEqual(["fill #D4FF3A", `circle ${OVERLAY_PX / 2}`, "fill #161A05", `text ${text}`]);
    }
    const dot = canvas();
    expect(overlayFor({ text: null, tone: "signal" }, "#D4FF3A", "#161A05", dot.el)).toHaveLength(OVERLAY_PX * OVERLAY_PX * 4);
    expect(dot.drawn).toEqual(["fill #D4FF3A", `circle ${OVERLAY_PX / 4}`]);
  });

  it("draws none, and never throws, when the canvas refuses", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const c = canvas();
    const g = c.el.getContext("2d") as unknown as { getImageData: () => never };
    g.getImageData = () => {
      throw new DOMException("The object is in an invalid state.", "InvalidStateError");
    };
    expect(overlayFor({ text: "3", tone: "signal" }, "#D4FF3A", "#161A05", c.el)).toBeNull();
    expect(warn).toHaveBeenCalled();
  });
});
