import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import type { ChatMessage } from "../chat/types";
import type { DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import type { DeskExtras } from "../hub/types";
import { Message } from "./Message";

// A boss's card is settled on the hub keeping it, the hub of the
// conversation it is in: this computer's by its own engine, another's by
// Desk's pairing; "already settled" only when that hub says so.

const net = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../hub/net", async (original) => ({
  ...(await original<typeof import("../hub/net")>()),
  pairedHub: () => net,
}));
vi.mock("@workforce/rich", () => ({
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
  RichMarkdown: ({ text }: { text: string }) => text,
}));

const HERE = { id: "here", label: "This Mac", url: "http://127.0.0.1:1", local: true, revision: "t" };
const DW = { id: "dw", label: "Driftwerk", url: "https://dw", local: false, revision: "t" };
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers({ "content-type": "application/json" }), json: async () => body, text: async () => JSON.stringify(body) });
/** What a hub without a route answers: its web page, or a bare 404. */
const routeless = [
  { ok: true, status: 200, statusText: "OK", headers: new Headers({ "content-type": "text/html" }), json: async () => ({}), text: async () => "<html></html>" },
  { ok: false, status: 404, statusText: "Not Found", headers: new Headers(), json: async () => ({}), text: async () => "" },
];
const local = { answerItem: vi.fn(), alwaysItem: vi.fn(), doneItem: vi.fn(), dropItem: vi.fn(), undoDecision: vi.fn() };
const posted = () => net.fetch.mock.calls.map(([method, path, body]) => [method, path, body?.data]);

let n = 0;
/** A card from the boss, in a conversation on hub `on`; its ids its own. */
const card = (on: string, desk: (id: string) => DeskExtras) => {
  const id = `c${++n}`;
  const message: ChatMessage = { id: `m${n}`, role: "assistant", content: "", at: "2026-12-19T10:00:00Z", status: "complete", tools: [], desk: desk(id) };
  render(<Message message={message} author="Allan" authorKey={`${on}/allan`} youOn={on} onSubmitForm={() => true} />);
  return id;
};
const asked = (id: string): DeskExtras => ({ item: { itemId: id, question: "Ship the export?", options: ["Ship it", "Wait"] } });
const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));

beforeEach(() => {
  net.fetch.mockReset();
  Object.values(local).forEach((f) => f.mockReset().mockResolvedValue({ done: "Answered." }));
  useDesk.setState({ hub: local as unknown as DeskHub });
  useChat.setState({ hubs: [HERE, DW] });
});
afterEach(cleanup);

describe("a boss's card", () => {
  it("on this computer's hub is answered there", async () => {
    const id = card("here", asked);
    await press("Ship it");
    expect(local.answerItem).toHaveBeenCalledWith(id, "Ship it");
    expect(net.fetch).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("You answered: Ship it");
  });

  it("on another hub is answered on that hub, not this computer's", async () => {
    net.fetch.mockResolvedValue(json({ done: "Shipping." }));
    const id = card("dw", asked);
    await press("Ship it");
    expect(posted()).toEqual([["POST", `/api/desk/items/${id}/answer`, '{"answer":"Ship it"}']]);
    expect(local.answerItem).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("You answered: Ship it. Shipping.");
  });

  it("says it was already settled only when the hub keeping it says so", async () => {
    net.fetch.mockResolvedValue(json({ error: "That was already settled." }, 409));
    card("dw", asked);
    await press("Ship it");
    expect(screen.getByRole("status").textContent).toBe("Already settled.");
  });

  it("says what the hub said where it has no such card, and leaves it open", async () => {
    net.fetch.mockResolvedValue(json({ error: "That isn’t open any more." }, 404));
    card("dw", asked);
    await press("Ship it");
    expect(screen.getByRole("alert").textContent).toBe("That isn’t there any more.");
    expect(screen.queryByText("Already settled.")).toBeNull();
  });

  it.each(routeless)("says a hub without the route can't take it, and leaves it open ($status)", async (res) => {
    net.fetch.mockResolvedValue(res);
    card("dw", asked);
    await press("Ship it");
    expect(screen.getByRole("alert").textContent).toBeTruthy();
    expect(screen.queryByText("Already settled.")).toBeNull();
    expect(screen.getByRole("button", { name: "Ship it" })).toBeTruthy();
  });

  it("can't be answered while Desk doesn't reach its hub", () => {
    useChat.setState({ hubs: [HERE] });
    card("dw", asked);
    expect((screen.getByRole("button", { name: "Ship it" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("is dropped, marked done and its decision undone on the hub keeping it", async () => {
    net.fetch.mockResolvedValue(json({ done: "Done." }));
    const parked = card("dw", (id) => ({ item: { itemId: id, question: "Rename the bucket?", options: [], parked: true } }));
    await press(/^Drop/);
    const forYou = card("dw", (id) => ({ item: { itemId: id, forYou: true, question: "Rotate the deploy key" } }));
    await press(/^Done:/);
    const decided = card("dw", (id) => ({ decisions: [{ id, text: "told it to wait for green CI", why: "red main blocks deploys", undo: "undo" }] }));
    await press(/^Undo:/);
    expect(posted().map(([, path]) => path)).toEqual([`/api/desk/items/${parked}/drop`, `/api/desk/items/${forYou}/done`, `/api/desk/decisions/${decided}/undo`]);
    expect(Object.values(local).every((f) => !f.mock.calls.length)).toBe(true);
  });
});
