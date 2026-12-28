import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import type { ChatMessage } from "../chat/types";
import type { DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import type { FormQuestion } from "../hub/types";
import { Message } from "../rooms/Message";
import { listsForm } from "../rooms/Overseer";

// A form the boss asks on one card, in its chat: every question drawn on
// the card, and all their answers sent together, by key, to the hub
// keeping it.

const net = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../hub/net", async (original) => ({
  ...(await original<typeof import("../hub/net")>()),
  pairedHub: () => net,
}));
vi.mock("@workforce/rich", () => ({
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
  RichMarkdown: ({ text }: { text: string }) => text,
}));

const DW = { id: "dw", label: "Driftwerk", url: "https://dw", local: false, revision: "t" };
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers({ "content-type": "application/json" }), json: async () => body, text: async () => JSON.stringify(body) });
const posted = () => net.fetch.mock.calls.map(([method, path, body]) => [method, path, body?.data && JSON.parse(body.data)]);

const FORM: FormQuestion[] = [
  { key: "region", question: "Which region does the export run in?", options: ["EU", "US"] },
  { key: "extras", question: "Which extras should it keep?", options: ["Alerts", "Backups", "Logs"], multi: true },
  { key: "name", question: "What is the export called?" },
  { key: "when", question: "When should it run?", options: ["Nightly", "Hourly"] },
  { key: "owner", question: "Who looks after it?" },
];

let n = 0;
/** The form in words, as its hub lists it where no form is drawn. */
const listed = (questions: FormQuestion[]) =>
  questions.map((q, i) => `${i + 1}. ${q.question}${q.options ? ` (${q.options.join(" / ")}${q.multi ? ", any of them" : ""})` : ""}`).join("\n");
const messageOf = (id: string, questions: FormQuestion[], content: string, parked = false): ChatMessage => ({
  id: `m-${id}`,
  role: "assistant",
  content,
  at: "2026-12-28T10:00:00Z",
  status: "complete",
  tools: [],
  desk: { item: { itemId: id, question: "A few details for the export.", questions, parked } },
});
const card = (questions: FormQuestion[] = FORM, content = `A few details for the export.\n\n${listed(FORM)}\n\nNothing else waits on it.`, parked = false) => {
  const id = `f${++n}`;
  const view = render(<Message message={messageOf(id, questions, content, parked)} author="Desk" authorKey="dw/desk" youOn="dw" onSubmitForm={() => true} />);
  return { id, again: (q: FormQuestion[]) => view.rerender(<Message message={messageOf(id, q, content, parked)} author="Desk" authorKey="dw/desk" youOn="dw" onSubmitForm={() => true} />) };
};
const row = (question: string) => within(screen.getByText(question).closest("li")!);
const send = () => act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send answers" })));

beforeEach(() => {
  net.fetch.mockReset();
  useDesk.setState({ hub: {} as DeskHub });
  useChat.setState({ hubs: [DW] });
});
afterEach(cleanup);

describe("a form on one card", () => {
  it("draws every question, as chips where it offers answers and a box where it takes your words", () => {
    card();
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(row("Which region does the export run in?").getAllByRole("radio").map((r) => r.textContent)).toEqual(["EU", "US"]);
    expect(row("Which extras should it keep?").getAllByRole("checkbox").map((r) => r.textContent)).toEqual(["Alerts", "Backups", "Logs"]);
    expect(row("Which extras should it keep?").getByText("Choose any of these.")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "What is the export called?" })).toBeTruthy();
    expect(screen.queryByText(/\(EU \/ US\)/)).toBeNull();
    expect(screen.getByText("Nothing else waits on it.")).toBeTruthy();
    expect(screen.queryByText("Answer in this chat.")).toBeNull();
    expect((screen.getByRole("button", { name: "Send answers" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends every answer together, by key, to the hub keeping it, and then shows them", async () => {
    net.fetch.mockResolvedValue(json({ done: "Sent." }));
    const { id } = card();
    fireEvent.click(row("Which region does the export run in?").getByRole("radio", { name: "EU" }));
    fireEvent.click(row("Which extras should it keep?").getByRole("checkbox", { name: "Logs" }));
    fireEvent.click(row("Which extras should it keep?").getByRole("checkbox", { name: "Alerts" }));
    fireEvent.change(screen.getByRole("textbox", { name: "What is the export called?" }), { target: { value: " Nightly export " } });
    fireEvent.click(row("When should it run?").getByRole("radio", { name: "Hourly" }));
    expect(screen.getByText(/4 of 5 answered · the rest go as not answered/)).toBeTruthy();
    await send();
    expect(posted()).toEqual([
      [
        "POST",
        `/api/desk/items/${id}/answer`,
        {
          questions: [
            { key: "region", answer: "EU" },
            { key: "extras", answer: ["Alerts", "Logs"] },
            { key: "name", answer: "Nightly export" },
            { key: "when", answer: "Hourly" },
            { key: "owner", answer: "" },
          ],
        },
      ],
    ]);
    expect(screen.getByRole("status").textContent).toBe("You answered.");
    expect(row("Which extras should it keep?").getByText("Alerts, Logs")).toBeTruthy();
    expect(row("Who looks after it?").getByText("Not answered")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send answers" })).toBeNull();
  });

  it("shows the answers its hub read once it was answered", () => {
    card(FORM.map((q) => ({ ...q, answer: q.key === "region" ? "US" : undefined })));
    expect(row("Which region does the export run in?").getByText("US")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send answers" })).toBeNull();
  });

  it("says it was answered already when its hub says so", async () => {
    net.fetch.mockResolvedValue(json({ error: "That was already settled." }, 409));
    card();
    fireEvent.click(row("When should it run?").getByRole("radio", { name: "Nightly" }));
    await send();
    expect(screen.getByRole("status").textContent).toBe("Already answered.");
  });

  it("keeps what you gave and says why when the hub refuses it", async () => {
    net.fetch.mockResolvedValue(json({ error: "“colour” isn't a question of this form." }, 400));
    card();
    fireEvent.click(row("When should it run?").getByRole("radio", { name: "Nightly" }));
    await send();
    expect(screen.getByRole("alert").textContent).toContain("isn't a question of this form");
    expect(row("When should it run?").getByRole("radio", { name: "Nightly" }).getAttribute("aria-checked")).toBe("true");
  });

  it("shows the answers and locks once its hub says it was answered while it shows", () => {
    const { again } = card();
    fireEvent.click(row("When should it run?").getByRole("radio", { name: "Nightly" }));
    again(FORM.map((q) => ({ ...q, answer: q.key === "when" ? "Hourly" : undefined })));
    expect(row("When should it run?").getByText("Hourly")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send answers" })).toBeNull();
  });

  it("is dropped unanswered on its hub where it was set aside, and never offers that otherwise", async () => {
    net.fetch.mockResolvedValue(json({ done: "Dropped." }));
    const { id } = card(FORM, "A few details for the export.", true);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Drop" })));
    expect(posted()).toEqual([["POST", `/api/desk/items/${id}/drop`, undefined]]);
    expect(screen.getByRole("status").textContent).toBe("Dropped.");
    cleanup();
    card();
    expect(screen.queryByRole("button", { name: "Drop" })).toBeNull();
  });

  it("offers an answer given twice once, and sends it once", async () => {
    net.fetch.mockResolvedValue(json({ done: "Sent." }));
    card([{ key: "extras", question: "Which extras?", options: ["Alerts", "Logs", "Alerts"], multi: true }], "Which extras?");
    expect(screen.getAllByRole("checkbox").map((c) => c.textContent)).toEqual(["Alerts", "Logs"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Alerts" }));
    await send();
    expect(posted()[0]![2]).toEqual({ questions: [{ key: "extras", answer: ["Alerts"] }] });
  });
});

describe("the hub's listing of a form in words", () => {
  it("is known whole, and cut short with how many more Desk shows, as the hub writes both", () => {
    expect(listsForm(listed(FORM), FORM)).toBe(true);
    const lines = listed(FORM).split("\n");
    expect(listsForm(`${lines.slice(0, 2).join("\n")}\n…and 3 more questions in Desk`, FORM)).toBe(true);
    expect(listsForm(`${lines.slice(0, 4).join("\n")}\n…and 1 more question in Desk`, FORM)).toBe(true);
    expect(listsForm("…and 5 more questions in Desk", FORM)).toBe(true);
  });

  it("is never the boss's own words, nor a listing of another form", () => {
    const lines = listed(FORM).split("\n");
    expect(listsForm("Nothing else waits on it.", FORM)).toBe(false);
    expect(listsForm(`${lines.slice(0, 2).join("\n")}\n…and 2 more questions in Desk`, FORM)).toBe(false);
    expect(listsForm(lines.slice(0, 4).join("\n"), FORM)).toBe(false);
    expect(listsForm(listed(FORM.slice(1)), FORM)).toBe(false);
  });
});
