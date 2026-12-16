import { describe, expect, it, vi } from "vitest";
import { latest, LEAST, resized } from "./window";

describe("opening and closing the face's window", () => {
  it("applies the first wish, then only wishes that change what's applied, one at a time", async () => {
    const applied: boolean[] = [];
    let finish = () => undefined as void;
    const apply = vi.fn((on: boolean) => {
      applied.push(on);
      return new Promise<boolean>((done) => (finish = () => done(true)));
    });
    const show = latest(apply);

    const first = show(false);
    await Promise.resolve();
    expect(applied).toEqual([false]);
    void show(true);
    void show(false);
    void show(true);
    expect(applied).toEqual([false]);
    finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(applied).toEqual([false, true]);
    finish();
    await first;
    await show(true);
    expect(applied).toEqual([false, true]);
  });

  it("comes to the last of wishes made together", async () => {
    const apply = vi.fn(() => Promise.resolve(true));
    const show = latest(apply);
    void show(true);
    await show(false);
    expect(apply.mock.calls).toEqual([[false]]);
  });

  it("tries a wish that failed again with the next one", async () => {
    const apply = vi.fn((_: boolean) => Promise.resolve(apply.mock.calls.length > 1));
    const show = latest(apply);
    await show(true);
    await show(true);
    await show(true);
    expect(apply.mock.calls).toEqual([[true], [true]]);
  });
});

describe("pulling the face's corner", () => {
  const from = { x: 500, y: 400, width: 184, height: 212 };

  it("grows and shrinks the window by how far it's pulled on the screen", () => {
    expect(resized(from, { x: 1500, y: 1200 })).toEqual({ width: 1184, height: 1012 });
    expect(resized(from, { x: 450.4, y: 380.6 })).toEqual({ width: 134, height: 193 });
  });

  it("never makes it smaller than the least a face can be", () => {
    expect(resized(from, { x: 0, y: 0 })).toEqual(LEAST);
  });
});
