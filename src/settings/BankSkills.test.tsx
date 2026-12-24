import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BankSkill } from "../hub/bankSkills";

const hub = vi.hoisted(() => ({
  skills: [] as BankSkill[],
  calls: [] as { hub: string; method: string; path: string }[],
}));
vi.mock("../hub/client", async (original) => {
  const actual = await original<typeof import("../hub/client")>();
  return {
    ...actual,
    hubCall: vi.fn(async (at: { id: string }, method: string, path: string) => {
      hub.calls.push({ hub: at.id, method, path });
      if (method === "GET") return { skills: hub.skills };
      const skill = decodeURIComponent(path.split("/skills/")[1] ?? "");
      hub.skills = hub.skills.filter((s) => s.skill !== skill);
      return { revoked: skill };
    }),
  };
});

const { useChat } = await import("../chat/store");
const { BankSkills } = await import("./BankSkills");
const { BANK_SKILLS_FEATURE } = await import("../hub/bankSkills");

const dw = { id: "dw", label: "Driftwerk", url: "https://dw.example", local: false, revision: "t" };
const settled = () => act(async () => undefined);
const expenses: BankSkill = {
  skill: "expenses",
  accounts: [{ connection: "revolut", account: "a1", label: "Business •••• 1111" }],
  granted_at: new Date().toISOString(),
  last_read_at: null,
};

beforeEach(() => {
  hub.skills = [expenses, { ...expenses, skill: "budget", last_read_at: new Date().toISOString() }];
  hub.calls = [];
  useChat.setState({ hubs: [dw], hubFeatures: { dw: new Set([BANK_SKILLS_FEATURE]) } } as never);
});
afterEach(cleanup);

describe("the helpers that read your bank", () => {
  it("lists each with the accounts it may read, and revokes one after asking", async () => {
    render(<BankSkills />);
    await settled();
    const list = screen.getByRole("list", { name: "Helpers that read your bank" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((i) => i.getAttribute("aria-label"))).toEqual(["expenses", "budget"]);
    expect(items[0]!.textContent).toContain("Business •••• 1111");
    expect(items[0]!.textContent).toContain("hasn’t read it yet");
    expect(items[1]!.textContent).toContain("last read");
    fireEvent.click(screen.getByRole("button", { name: "Revoke expenses" }));
    expect(hub.calls.filter((c) => c.method === "DELETE")).toEqual([]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Revoke" })));
    expect(hub.calls.filter((c) => c.method === "DELETE")).toEqual([{ hub: "dw", method: "DELETE", path: "/api/desk/bank/skills/expenses" }]);
    expect(within(list).getAllByRole("listitem").map((i) => i.getAttribute("aria-label"))).toEqual(["budget"]);
  });

  it("shows nothing where no hub keeps them", async () => {
    useChat.setState({ hubFeatures: {} } as never);
    const { container } = render(<BankSkills />);
    await settled();
    expect(container.textContent).toBe("");
    expect(hub.calls).toEqual([]);
  });
});
