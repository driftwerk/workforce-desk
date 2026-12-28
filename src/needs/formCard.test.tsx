import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import type { ChatMessage } from "../chat/types";
import type { DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import type { FormQuestion } from "../hub/types";
import { Message } from "../rooms/Message";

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
const card = (questions: FormQuestion[] = FORM, content = `A few details for the export.\n\n${listed(FORM)}\n\nNothing else waits on it.`) => {
  const id = `f${++n}`;
  const message: ChatMessage = { id: `m${n}`, role: "assistant", content, at: "2026-12-28T10:00:00Z", status: "complete", tools: [], desk: { item: { itemId: id, question: "A few details for the export.", questions } } };
  render(<Message message={message} author="Desk" authorKey="dw/desk" youOn="dw" onSubmitForm={() => true} />);
  return id;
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
    const id = card();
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
});
