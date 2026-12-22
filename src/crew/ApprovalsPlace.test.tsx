import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { useChat } from "../chat/store";
import type { Agent, HubAccount } from "../chat/types";
import { ApprovalsPlace } from "./ApprovalsPlace";
import { APPROVALS_PLACE_FEATURE } from "../hub/asks";

const asked = vi.hoisted(() => [] as { method: string; path: string; body: string | null }[]);
const hubSays = vi.hoisted(() => ({ get: {} as unknown, put: 204, status: 200 }));
vi.mock("../hub/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hub/net")>()),
  pairedHub: () => ({
    fetch: async (method: string, path: string, body?: { data: string }) => {
      asked.push({ method, path, body: body ? body.data : null });
      if (method === "PUT") {
        return hubSays.put === 204 ? new Response(null, { status: 204 }) : new Response(JSON.stringify({ error: "no" }), { status: hubSays.put });
      }
      return new Response(JSON.stringify(hubSays.get), { status: hubSays.status, headers: { "content-type": "application/json" } });
    },
    socket: () => {
      throw new Error("no sockets here");
    },
  }),
}));

afterEach(() => {
  cleanup();
  asked.length = 0;
  Object.assign(hubSays, { get: {}, put: 204, status: 200 });
  useChat.setState({ hubFeatures: {} });
});

const hub: HubAccount = { id: "acme", label: "Acme", url: "https://hub.example.com", local: false, revision: "t" };
const scout: Agent = { hubId: "acme", id: "scout", name: "Scout", model: null, provider: null, isDefault: false };
const offered = () => act(() => useChat.getState().learnFeatures("acme", new Set([APPROVALS_PLACE_FEATURE])));
const choice = (name: string) => screen.getByRole("radio", { name });

describe("Where an agent's jobs and monitors ask you", () => {
  it("is hidden on a hub that doesn't keep it", () => {
    render(<ApprovalsPlace agent={scout} hub={hub} />);
    expect(screen.queryByText("Approvals from its jobs and monitors")).toBeNull();
    expect(asked).toEqual([]);
  });

  it("reads your boss's chat by default and sends them to the agent's chat when chosen", async () => {
    offered();
    hubSays.get = { asks: "dangerous", can_change: true, never: [] };
    render(<ApprovalsPlace agent={scout} hub={hub} />);
    await waitFor(() => expect(choice("Your boss’s chat").getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByText(/appears in your boss’s chat/)).toBeTruthy();
    fireEvent.click(choice("This agent’s chat"));
    await waitFor(() => expect(choice("This agent’s chat").getAttribute("aria-checked")).toBe("true"));
    expect(asked.find((a) => a.method === "PUT")).toEqual({ method: "PUT", path: "/api/agents/scout/sentinel-asks", body: JSON.stringify({ asks_in: "agent" }) });
    expect(screen.getByText(/appears in Scout’s chat/)).toBeTruthy();
  });

  it("keeps what stands and says why when the hub refuses", async () => {
    offered();
    hubSays.get = { asks: "dangerous", asks_in: "agent", can_change: true, never: [] };
    hubSays.put = 403;
    render(<ApprovalsPlace agent={scout} hub={hub} />);
    await waitFor(() => expect(choice("This agent’s chat").getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(choice("Your boss’s chat"));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Only its owner or an admin can change this.");
    expect(choice("This agent’s chat").getAttribute("aria-checked")).toBe("true");
  });

  it("is one stop in the tab order, moved between its choices with the arrow keys", async () => {
    offered();
    hubSays.get = { asks: "dangerous", asks_in: "boss", can_change: true, never: [] };
    render(<ApprovalsPlace agent={scout} hub={hub} />);
    await waitFor(() => expect(choice("Your boss’s chat").getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByRole("radiogroup", { name: "Where Scout’s jobs and monitors ask you" })).toBeTruthy();
    expect([choice("Your boss’s chat").tabIndex, choice("This agent’s chat").tabIndex]).toEqual([0, -1]);
    fireEvent.keyDown(choice("Your boss’s chat"), { key: "ArrowRight" });
    await waitFor(() => expect(choice("This agent’s chat").getAttribute("aria-checked")).toBe("true"));
    expect([choice("Your boss’s chat").tabIndex, choice("This agent’s chat").tabIndex]).toEqual([-1, 0]);
    expect(asked.filter((a) => a.method === "PUT")).toEqual([{ method: "PUT", path: "/api/agents/scout/sentinel-asks", body: JSON.stringify({ asks_in: "agent" }) }]);
  });

  it("says so for an agent its hub doesn't share with you", async () => {
    offered();
    hubSays.status = 404;
    render(<ApprovalsPlace agent={scout} hub={hub} />);
    expect(await screen.findByText("Scout isn’t shared with you on its hub.")).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("is shown but can't be changed by someone it is only listed to", async () => {
    offered();
    hubSays.get = { asks: "dangerous", asks_in: "boss", can_change: false, never: [] };
    render(<ApprovalsPlace agent={scout} hub={hub} />);
    await waitFor(() => expect((choice("Your boss’s chat") as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByText("Only its owner or an admin can change this.")).toBeTruthy();
  });
});
