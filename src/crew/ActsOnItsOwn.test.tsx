import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Agent, HubAccount } from "../chat/types";
import { ActsOnItsOwn } from "./ActsOnItsOwn";
import { actsOnItsOwn } from "../hub/asks";

// The agent's hub, asked over the paired path: each request recorded, and
// answered as `hubSays` says.
const asked = vi.hoisted(() => [] as { hub: string; method: string; path: string; body: string | null }[]);
const hubSays = vi.hoisted(() => ({ status: 200, get: {} as unknown, put: 204 }));
vi.mock("../hub/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hub/net")>()),
  pairedHub: (hub: { id: string }) => ({
    fetch: async (method: string, path: string, body?: { data: string }) => {
      asked.push({ hub: hub.id, method, path, body: body ? body.data : null });
      if (method === "PUT") {
        return hubSays.put === 204
          ? new Response(null, { status: 204 })
          : new Response(JSON.stringify({ error: "Only this agent's owner or an admin can change what it asks you about." }), { status: hubSays.put });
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
  Object.assign(hubSays, { status: 200, get: {}, put: 204 });
});

const hub: HubAccount = { id: "acme", label: "Acme", url: "https://hub.example.com", local: false, revision: "t" };
const scout: Agent = { hubId: "acme", id: "scout", name: "Scout", model: null, provider: null, isDefault: false };

const NEVER = ["would let a secret out, which can't be taken back", "would move money, which can't be undone"];

describe("Whether an agent acts on its own", () => {
  it("is read from its own hub, what it still asks and the rules people set with it", async () => {
    hubSays.get = { asks: "risky", never: [...NEVER, 7], still_asked_by: [{ by: "policy", name: "No deploys", tool: "exec.run" }, { by: "other" }] };
    expect(await actsOnItsOwn(hub, "a b")).toEqual({
      asks: "risky",
      canChange: true,
      never: NEVER,
      stillAskedBy: [{ by: "policy", name: "No deploys", tool: "exec.run" }],
    });
    expect(asked).toEqual([{ hub: "acme", method: "GET", path: "/api/agents/a%20b/sentinel-asks", body: null }]);
  });

  it("shows what it still asks while it acts on its own, and flips to asking first", async () => {
    hubSays.get = { asks: "dangerous", never: NEVER, still_asked_by: [{ by: "rule", name: "r1", tool: "email.send" }] };
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    const own = await screen.findByRole("radio", { name: "Acts on its own" });
    expect(own.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("list", { name: "What it still asks you about" }).textContent).toContain("would move money");
    expect(screen.getByRole("list", { name: "Rules that make it ask" }).textContent).toContain("email.send · a permission rule on this agent");

    fireEvent.click(screen.getByRole("radio", { name: "Asks first" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "Asks first" }).getAttribute("aria-checked")).toBe("true"));
    expect(asked.at(-1)).toEqual({ hub: "acme", method: "PUT", path: "/api/agents/scout/sentinel-asks", body: JSON.stringify({ asks: "risky" }) });
    expect(screen.getByText("Scout asks you first before anything risky.")).toBeTruthy();
  });

  it("says who may change it when its hub refuses, and keeps what it was", async () => {
    hubSays.get = { asks: "dangerous", never: NEVER, still_asked_by: [] };
    hubSays.put = 403;
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    fireEvent.click(await screen.findByRole("radio", { name: "Asks first" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Only its owner or an admin can change this.");
    expect(screen.getByRole("radio", { name: "Acts on its own" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("list", { name: "Rules that make it ask" })).toBeNull();
  });

  it("can't be flipped by someone its hub says may only see it", async () => {
    hubSays.get = { asks: "dangerous", can_change: false, never: NEVER, still_asked_by: [] };
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    const first = await screen.findByRole("radio", { name: "Asks first" });
    expect((first as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Only its owner or an admin can change this.")).toBeTruthy();
    fireEvent.click(first);
    expect(asked.filter((a) => a.method === "PUT")).toEqual([]);
  });

  it("says so where its hub doesn't have the switch", async () => {
    hubSays.status = 404;
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    expect(await screen.findByText("Scout's hub doesn't have this setting yet.")).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("says why it couldn't be read, and reads it again", async () => {
    hubSays.status = 500;
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    await screen.findByRole("alert");
    Object.assign(hubSays, { status: 200, get: { asks: "risky", never: NEVER, still_asked_by: [] } });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    const first = await screen.findByRole("radio", { name: "Asks first" });
    expect(first.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is read and flipped on this computer's hub for an agent here", async () => {
    hubSays.get = { asks: "dangerous", can_change: true, never: NEVER, still_asked_by: [] };
    const here: HubAccount = { ...hub, id: "local", local: true };
    render(<ActsOnItsOwn agent={{ ...scout, hubId: "local" }} hub={here} />);
    fireEvent.click(await screen.findByRole("radio", { name: "Asks first" }));
    await waitFor(() => expect(asked.at(-1)).toEqual({ hub: "local", method: "PUT", path: "/api/agents/scout/sentinel-asks", body: JSON.stringify({ asks: "risky" }) }));
  });
});
