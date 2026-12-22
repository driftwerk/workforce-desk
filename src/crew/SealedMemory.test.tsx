import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, HubAccount } from "../chat/types";
import type { SealedItem } from "./sealed";

const hub = vi.hoisted(() => ({
  items: [] as SealedItem[],
  calls: [] as { method: string; path: string }[],
  refuse: false,
  missing: false,
  full: false,
}));
vi.mock("../hub/client", async (original) => {
  const actual = await original<typeof import("../hub/client")>();
  return {
  ...actual,
  hubCall: vi.fn(async (_hub: unknown, method: string, path: string) => {
    hub.calls.push({ method, path });
    if (hub.missing) throw new actual.HubError(404, "Not Found");
    if (hub.refuse) throw new Error("The hub couldn’t read that.");
    const id = path.split("/sealed/")[1];
    if (method === "GET") return { items: hub.items, full: hub.full };
    if (id) {
      hub.items = hub.items.filter((i) => i.id !== decodeURIComponent(id));
      return { forgotten: 1 };
    }
    const forgotten = hub.items.length;
    hub.items = [];
    return { forgotten };
  }),
  };
});

const { useChat } = await import("../chat/store");
const { SealedMemory } = await import("./SealedMemory");
const { scopeName } = await import("./sealed");

const robin = { hubId: "dw", id: "robin", name: "Robin" } as Agent;
const dw = {
  id: "dw",
  url: "http://dw",
  label: "DW",
  local: false,
} as HubAccount;
const item = (id: string, content: string, scopes: string[]): SealedItem => ({
  id,
  content,
  scopes,
  kept_at: new Date().toISOString(),
});
const settled = () => act(async () => undefined);
const shown = async () => {
  render(<SealedMemory agent={robin} hub={dw} />);
  await settled();
};

beforeEach(() => {
  Object.assign(hub, {
    items: [
      item("sealed-1", "Rent leaves NatWest on the 3rd", ["bank"]),
      item("sealed-2", "The dentist visit is about an abscess", ["private"]),
    ],
    calls: [],
    refuse: false,
    missing: false,
    full: false,
  });
  useChat.setState({ hubFeatures: { dw: new Set(["desk.sealed"]) } });
});

afterEach(cleanup);

describe("SealedMemory", () => {
  it("lists what the agent keeps sealed, with what each is sealed to", async () => {
    await shown();
    const list = screen.getByRole("list", { name: "What Robin keeps sealed" });
    expect(
      within(list).getByText("Rent leaves NatWest on the 3rd"),
    ).toBeTruthy();
    expect(within(list).getByText(/^Bank · /)).toBeTruthy();
    expect(within(list).getByText(/^Private · /)).toBeTruthy();
    expect(hub.calls).toEqual([
      { method: "GET", path: "/api/desk/agents/robin/sealed" },
    ]);
  });

  it("forgets one", async () => {
    await shown();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Forget: Rent leaves NatWest on the 3rd",
      }),
    );
    await settled();
    expect(hub.calls.at(-1)).toEqual({
      method: "DELETE",
      path: "/api/desk/agents/robin/sealed/sealed-1",
    });
    expect(screen.queryByText("Rent leaves NatWest on the 3rd")).toBeNull();
    expect(
      screen.getByText("The dentist visit is about an abscess"),
    ).toBeTruthy();
  });

  it("forgets all only once asked", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Forget all" }));
    const dialog = screen.getByRole("dialog");
    expect(hub.calls.every((c) => c.method === "GET")).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Forget all" }));
    await settled();
    expect(hub.calls.at(-1)).toEqual({
      method: "DELETE",
      path: "/api/desk/agents/robin/sealed",
    });
    expect(screen.getByText("Nothing sealed yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Forget all" })).toBeNull();
  });

  it("says why when the hub can't be read, and reads again when asked", async () => {
    hub.refuse = true;
    await shown();
    expect(screen.getByRole("alert").textContent).toContain("couldn’t read");
    hub.refuse = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settled();
    expect(screen.getByText("Rent leaves NatWest on the 3rd")).toBeTruthy();
  });

  it("says when the hub doesn't keep sealed memory yet", async () => {
    hub.missing = true;
    await shown();
    expect(screen.getByRole("status").textContent).toContain("doesn’t keep sealed memory yet");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("tells you when the agent keeps as much sealed as it may", async () => {
    hub.full = true;
    await shown();
    expect(screen.getByText(/keeps as much sealed with you as they may/)).toBeTruthy();
  });

  it("forgets an item once however often it is pressed", async () => {
    await shown();
    const button = screen.getByRole("button", { name: "Forget: Rent leaves NatWest on the 3rd" });
    fireEvent.click(button);
    fireEvent.click(button);
    await settled();
    expect(hub.calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("isn't shown for a hub that keeps nothing sealed", async () => {
    useChat.setState({ hubFeatures: { dw: new Set() } });
    await shown();
    expect(screen.queryByRole("heading", { name: "Sealed memory" })).toBeNull();
    expect(hub.calls).toEqual([]);
  });

  it("names each scope in words", () => {
    expect(scopeName("bank")).toBe("Bank");
    expect(scopeName("private")).toBe("Private");
    expect(scopeName("health")).toBe("Health");
  });
});
