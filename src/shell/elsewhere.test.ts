import { expect, it, vi } from "vitest";

const heard = vi.hoisted(() => ({ on: null as null | ((e: { payload: unknown }) => void), focused: vi.fn(async () => undefined) }));
vi.mock("../platform", async (real) => ({
  ...(await real<object>()),
  inApp: true,
  listen: async (_: string, on: (e: { payload: unknown }) => void) => {
    heard.on = on;
    return () => {};
  },
  focusMainWindow: heard.focused,
}));

const { useNeedsYou } = await import("../needs/store");
const { hearElsewhere } = await import("./elsewhere");

it("opens an item of Needs you a grid's own window sends, and comes forward", () => {
  hearElsewhere();
  heard.on!({ payload: { kind: "need", hubId: "home", id: "n1" } });
  expect(useNeedsYou.getState().picked).toEqual({ hubId: "home", id: "n1" });
  expect(heard.focused).toHaveBeenCalled();
});
