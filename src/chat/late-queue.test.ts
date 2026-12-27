import { expect, it, vi } from "vitest";
import { draftKey } from "../restore/drafts";
import type { StateEntry } from "../restore/store";

const file = vi.hoisted(() => ({ read: (_: Record<string, StateEntry>) => {} }));
vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  stateLoad: () => new Promise<Record<string, StateEntry>>((done) => (file.read = done)),
  statePut: () => Promise.resolve(),
  stateRemove: () => Promise.resolve(),
}));
vi.mock("./conversation", async (original) => ({
  ...(await original<typeof import("./conversation")>()),
  Conversation: class {
    close() {}
    endsOwnTurns() {}
  },
}));

const { deskState } = await import("../restore/boot");
const { useChat } = await import("./store");

const texts = (key: string) => useChat.getState().queues[key]?.items.map((i) => i.text) ?? [];
const kept = (text: string): StateEntry => ({ value: { items: [{ id: text, text }] } });

it("keeps what was queued before a quit when more is queued before Desk's file is read, and brings nothing back later", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ messages: [], more: false }), { headers: { "content-type": "application/json" } })));
  useChat.setState({
    hubs: [{ id: "acme", label: "Acme", url: "https://acme.example.com", local: false, revision: "t" }],
    roster: ["scout", "kit"].map((id) => ({ hubId: "acme", id, name: id, model: null, provider: null, isDefault: false })),
  });
  const reading = deskState.load();
  useChat.getState().openDm("acme/scout");
  useChat.getState().enqueue("acme/scout", "and prod");
  file.read({ [draftKey.queue("acme/scout")]: kept("and staging"), [draftKey.queue("acme/kit")]: kept("sent since") });
  await reading;
  await vi.waitFor(() => expect(texts("acme/scout")).toEqual(["and staging", "and prod"]));
  expect(useChat.getState().queues["acme/scout"]!.paused).toBe(true);
  expect(deskState.get(draftKey.queue("acme/scout"))).toMatchObject({ items: [{ text: "and staging" }, { text: "and prod" }] });

  deskState.remove(draftKey.queue("acme/kit"));
  useChat.getState().openDm("acme/kit");
  await new Promise((r) => setTimeout(r, 0));
  expect(texts("acme/kit")).toEqual([]);
  vi.unstubAllGlobals();
});
