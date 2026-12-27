import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../chat/types";
import { DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import { lookForNeed, needsMoved, READ_EVERY_MS, resetNeeds, useNeedsYou } from "../needs/store";
import { useChat } from "../chat/store";
import type { DeskSocket, DeskTransport } from "../hub/transport";
import type { DeskExtras } from "../hub/types";
import { Message } from "./Message";
import { dmOnScreen } from "../unread/presence";
import { answerOptions, answeredText, closest, recommended } from "./Answers";
import { decisionParts, firstSentence, readNeed, readNeedsPost } from "./Overseer";

const net = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../hub/net", async (original) => ({ ...(await original<typeof import("../hub/net")>()), pairedHub: () => net }));
vi.mock("@workforce/rich", () => ({
  RichMarkdown: ({ text }: { text: string }) => text,
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emitTo: vi.fn(() => Promise.resolve()) }));

/** What Desk asked the hub, and what it answers: each route its own. */
let asked: { method: string; path: string; body?: unknown }[];
let answer: (path: string) => Response;
const transport: DeskTransport = {
  fetch: async (method, path, body) => {
    asked.push({ method, path, body: body ? JSON.parse(String(body.data)) : undefined });
    return answer(path);
  },
  socket: () => ({}) as DeskSocket,
};
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

beforeEach(() => {
  asked = [];
  answer = () => ok({ done: "Answered." });
  useDesk.setState({ hub: new DeskHub(transport) });
});
afterEach(() => {
  cleanup();
  useDesk.setState({ hub: null });
});

const said = (content: string, desk: DeskExtras, delivery?: ChatMessage["delivery"]): ChatMessage => ({
  id: "m1",
  role: "assistant",
  content,
  at: "2026-11-12T19:40:00Z",
  status: "complete",
  tools: [],
  delivery,
  desk,
});

const show = (m: ChatMessage) => render(<Message message={m} author="Desk" onSubmitForm={() => true} />);

const UPDATE: DeskExtras = {
  update: {
    sessions: [
      {
        sessionId: "s1",
        name: "Billing migration",
        purpose: "moving billing onto the new ledger.",
        text: "found why the export crashes. The fix's tests pass and it's opening the pull request now.",
        refs: [
          { kind: "pr", id: "#622", url: "https://example.test/pr/622" },
          { kind: "ticket", id: "MAN-5" },
        ],
      },
    ],
    decisions: [
      { id: "d1", text: "told it to wait for green CI", why: "red main blocks everyone's deploys", undo: "undo" },
      { id: "d2", text: "let it wait", why: "it was working and nothing waited on you", undo: null },
      { id: "d3", text: "let it wait", why: "It was working and nothing waited on you.", undo: null },
    ],
    waiting: [
      {
        itemId: "i1",
        text: "Should saved emails get the new wording too?",
        age: "40 min",
        holdingUp: "Billing migration is paused on this",
        recommendation: "I'd rewrite saved copies, so nobody gets resent the old wording.",
        options: ["Rewrite saved copies", "Only new ones"],
      },
    ],
  },
};

describe("a boss's update, laid out", () => {
  it("says what happened first, then what needs you, then what it did: no box, its kind a word after the time", () => {
    const { container } = show(said("**Billing migration** — …", UPDATE, "update"));
    expect(container.querySelector(".msg-kind")?.textContent?.trim()).toBe("update");
    const parts = [...container.querySelector(".msg-text.overseer")!.children].map((e) => e.className);
    expect(parts).toEqual(["upd-head", "needs", "did"]);
    expect(container.querySelector(".dm-action")).toBeNull();
    // One line per session, its dot first and its first sentence; the rest muted; purpose and refs faint under it.
    const line = container.querySelector(".upd-line")!;
    expect(line.querySelector(".dot")).toBeTruthy();
    expect(line.textContent).toBe("Billing migration found why the export crashes.");
    expect(container.querySelector(".upd-rest")?.textContent).toBe("The fix's tests pass and it's opening the pull request now.");
    expect(container.querySelector(".upd-sub")?.className).toContain("faint");
    expect(container.querySelector(".upd-sub")?.textContent).toBe("moving billing onto the new ledger · #622 · MAN-5");
    expect(container.querySelector("a.ref")?.textContent).toBe("#622");
  });

  it("dots a session by its own state", () => {
    useDesk.setState((d) => ({ sessions: { ...d.sessions, s1: { id: "s1", state: "working" } as never } }));
    const { container } = show(said("…", UPDATE, "update"));
    expect(container.querySelector(".upd-line .dot")?.className).toContain("dot-working");
    useDesk.setState((d) => {
      const { s1: _gone, ...rest } = d.sessions;
      return { sessions: rest };
    });
  });

  it("sets what needs you apart: its label with the wait, one bold question, I'd say, the recommended answer filled, Hold plain", () => {
    const { container } = show(said("…", UPDATE, "update"));
    const needs = container.querySelector("section.needs")!;
    expect(needs.querySelector(".sec-label")?.textContent).toBe("Needs you · waiting 40 min");
    expect(needs.querySelector(".needs-q")?.textContent).toBe("Should saved emails get the new wording too?");
    expect(needs.querySelector(".needs-rec")?.textContent).toBe("I'd say:");
    expect(screen.getByRole("button", { name: "Rewrite saved copies" }).className).toContain("btn-blocked");
    expect(screen.getByRole("button", { name: "Only new ones" }).className).not.toContain("btn-blocked");
    expect(screen.getByRole("button", { name: "Hold, I'll look" }).className).toContain("link");
    expect(screen.getByText("Billing migration is paused on this").className).toContain("faint");
  });

  it("holds what needs you without asking the hub, and offers it again", () => {
    show(said("…", UPDATE, "update"));
    fireEvent.click(screen.getByRole("button", { name: "Hold, I'll look" }));
    expect(screen.getByText(/Left open\. Nothing was sent\./)).toBeTruthy();
    expect(asked).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Answer now" }));
    expect(screen.getByRole("button", { name: "Only new ones" })).toBeTruthy();
  });

  it("keeps what you held held when drawn again", () => {
    const m = said("…", { update: { waiting: [{ itemId: "held1", text: "Ship it?", options: ["Yes", "No"] }] } }, "update");
    const r = show(m);
    fireEvent.click(screen.getByRole("button", { name: "Hold, I'll look" }));
    r.unmount();
    show(m);
    expect(screen.getByText(/Left open/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes" })).toBeNull();
  });

  it("answers what waits through the hub, which settles it", async () => {
    show(said("…", UPDATE, "update"));
    fireEvent.click(screen.getByRole("button", { name: "Only new ones" }));
    await waitFor(() => expect(screen.getByText("You answered: Only new ones")).toBeTruthy());
    expect(asked).toContainEqual({ method: "POST", path: "/api/desk/items/i1/answer", body: { answer: "Only new ones" } });
    expect(screen.queryByRole("button", { name: "Rewrite saved copies" })).toBeNull();
  });

  it("says one settled elsewhere is settled, and remembers what you settled when drawn again", async () => {
    answer = () => new Response(JSON.stringify({ error: "That was already settled." }), { status: 409 });
    const m = said("…", { update: { waiting: [{ itemId: "i1b", text: "Ship it?", options: ["Yes", "No"] }] } }, "update");
    const r = show(m);
    expect(screen.getByRole("group", { name: "Your answer: Ship it?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    await waitFor(() => expect(screen.getByText("Already settled.")).toBeTruthy());
    r.unmount();
    show(m);
    expect(screen.getByText("Already settled.")).toBeTruthy();
  });

  it("takes the question, its items, its options and what isn't blocked as the hub says them", () => {
    const { container } = show(
      said(
        "…",
        {
          update: {
            waiting: [
              {
                itemId: "i9",
                text: "Two staging records need a decision. (long form)",
                question: "Two staging records need a decision before PR 3 can go for approval.",
                items: [{ text: "A user with no organisation.", detail: "Which organisation do they belong to?" }, "An id with roles but no user. Make those roles inactive?"],
                options: [{ label: "Deactivate · leave the user empty", recommended: true }, { label: "Leave both as they are" }],
                recommendation: "deactivate the roles",
                notBlocking: "Not blocking: #566 and #567 don't depend on it.",
              },
            ],
          },
        },
        "update",
      ),
    );
    expect(container.querySelector(".needs-q")?.textContent).toBe("Two staging records need a decision before PR 3 can go for approval.");
    const items = [...container.querySelectorAll(".needs-items li")];
    expect(items.map((li) => li.querySelector(".needs-lead")?.textContent)).toEqual(["A user with no organisation.", "An id with roles but no user."]);
    expect(items[0]!.textContent).toBe("A user with no organisation. Which organisation do they belong to?");
    expect(screen.getByRole("button", { name: "Deactivate · leave the user empty" }).className).toContain("btn-blocked");
    expect(screen.getByText("Not blocking: #566 and #567 don't depend on it.").className).toContain("faint");
    expect(container.textContent).not.toContain("(long form)");
  });
});

describe("what I did", () => {
  it("is one line per decision: what it did, then why muted, Undo at the right", () => {
    const { container } = show(said("…", UPDATE, "update"));
    const did = container.querySelector("section.did")!;
    expect(did.querySelector(".sec-label")?.textContent).toBe("What I did");
    const row = did.querySelector(".dec-row")!;
    expect(row.querySelector(".dec-action")?.textContent).toBe("Told it to wait for green CI.");
    expect(row.querySelector(".dec-text .muted")?.textContent?.trim()).toBe("Red main blocks everyone's deploys.");
    expect(screen.getByRole("button", { name: "Undo: Told it to wait for green CI" }).className).toContain("dec-undo");
    // No times from this hub: no empty column.
    expect(did.querySelector(".did-list")?.className).toContain("untimed");
    expect(did.querySelector(".dec-time")).toBeNull();
  });

  it("says a decision Desk refused as not done, with why and no Undo", () => {
    const { container } = show(
      said("…", {
        decisions: [
          { id: "r1", text: "didn't do: start a session for the export ticket", action: "Didn't do it.", why: "Your weekly Claude plan is at 96%", message: null, kind: "refused", undo: null },
          { id: "l1", text: "let it wait", action: "Let web wait.", why: "It was working.", message: null, kind: "left_alone" },
        ],
      }),
    );
    const rows = container.querySelectorAll(".dec-row");
    const action = rows[0]!.querySelector(".dec-action")!;
    expect(action.textContent).toBe("Didn't do: start a session for the export ticket.");
    expect(action.className).toContain("state-blocked");
    expect(rows[0]!.querySelector(".dec-text .muted")?.textContent?.trim()).toBe("Your weekly Claude plan is at 96%.");
    expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
    expect(screen.getByRole("button", { name: /I left it alone/ }).textContent).toBe("+ 1 time I left it alone, since it was working");
  });

  it("folds the times it did nothing into one line that opens", () => {
    const { container } = show(said("…", UPDATE, "update"));
    const fold = screen.getByRole("button", { name: /I left it alone/ });
    expect(fold.textContent).toBe("+ 2 times I left it alone, since it was working and nothing waited on you");
    expect(container.querySelectorAll(".dec-row .dec-action")).toHaveLength(1);
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect([...container.querySelectorAll(".dec-action")].map((e) => e.textContent)).toEqual(["Told it to wait for green CI.", "Let it wait.", "Let it wait."]);
  });

  it("says why it left it alone only when every time was for the same reason", () => {
    show(
      said(
        "…",
        {
          update: {
            decisions: [
              { id: "f1", text: "let it wait", why: "it was working" },
              { id: "f2", text: "sent nothing", why: "CI was still running" },
            ],
          },
        },
        "update",
      ),
    );
    expect(screen.getByRole("button", { name: /I left it alone/ }).textContent).toBe("+ 2 times I left it alone");
  });

  it("keeps the message it sent behind Message, and shows its time when the hub says it", () => {
    const quote = "Disregard my earlier answer about the key: use the staging key from the vault, not the production one.";
    const { container } = show(
      said(
        "…",
        {
          update: {
            decisions: [
              { id: "m1", text: `answered Partner sync: “${quote}”`, why: "its plan says staging only", undo: "correct", at: "2026-11-12T20:31:00Z" },
              { id: "m2", text: "sent a long note", action: "Asked it about its plan for production", message: "What is your plan for production?", why: "it had set aside its rule", kind: "acted", at: "2026-11-12T20:33:00Z" },
            ],
          },
        },
        "update",
      ),
    );
    expect(container.querySelector(".did-list")?.className).not.toContain("untimed");
    expect(container.querySelector(".dec-time")?.textContent).toMatch(/\d/);
    expect(container.querySelector(".dec-action")?.textContent).toBe("Answered Partner sync.");
    expect(container.textContent).not.toContain("Disregard my earlier");
    fireEvent.click(screen.getByRole("button", { name: "The message: Answered Partner sync" }));
    expect(container.querySelector(".dec-message")?.textContent).toBe(quote);
    expect(screen.getByRole("button", { name: "Correct: Answered Partner sync" })).toBeTruthy();
    expect(screen.getByText("Asked it about its plan for production.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "The message: Asked it about its plan for production" }));
    expect(screen.getByText("What is your plan for production?")).toBeTruthy();
  });

  it("undoes through the hub, and shows it undone", async () => {
    answer = () => ok({ done: "told Billing migration to go ahead" });
    show(said("…", UPDATE, "update"));
    fireEvent.click(screen.getByRole("button", { name: "Undo: Told it to wait for green CI" }));
    await waitFor(() => expect(screen.getByText("Undone: told Billing migration to go ahead.")).toBeTruthy());
    expect(asked).toContainEqual({ method: "POST", path: "/api/desk/decisions/d1/undo", body: undefined });
    expect(screen.getByText("Told it to wait for green CI.").className).toContain("dec-undone");
  });

  it("reads undone elsewhere or gone as undone; one that can't be loses its button", async () => {
    const one = (id: string, extra: object = {}) => said("…", { decisions: [{ id, text: `chose ${id}`, why: "a reason", undo: "undo", ...extra }] }, "notice");
    answer = () => new Response(JSON.stringify({ error: "That decision was already undone." }), { status: 409 });
    let r = show(one("e409"));
    fireEvent.click(screen.getByRole("button", { name: "Undo: Chose e409" }));
    await waitFor(() => expect(screen.getByText("Undone.")).toBeTruthy());
    r.unmount();
    answer = () => new Response(JSON.stringify({ error: "That decision isn’t there." }), { status: 404 });
    r = show(one("e404"));
    fireEvent.click(screen.getByRole("button", { name: "Undo: Chose e404" }));
    await waitFor(() => expect(screen.getByText("Undone.")).toBeTruthy());
    r.unmount();
    answer = () => new Response(JSON.stringify({ error: "What ran is fixed forward." }), { status: 400 });
    r = show(one("e400"));
    fireEvent.click(screen.getByRole("button", { name: "Undo: Chose e400" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("fixed forward"));
    expect(screen.queryByRole("button", { name: "Undo: Chose e400" })).toBeNull();
    r.unmount();
    const g = show(one("gone", { undone: true }));
    expect(g.container.querySelector(".dec-undo")).toBeNull();
    expect(screen.getByText("Undone.")).toBeTruthy();
  });

  it("names each decision's own button by its kind, none where it can't be undone; a lone decision has no label", () => {
    const { container } = show(
      said(
        "…",
        {
          decisions: [
            { id: "a", text: "started Lead picker", why: "you asked at 20:07", undo: "stop" },
            { id: "b", text: "interrupted Eden", why: "it was looping", undo: "resume" },
            { id: "c", text: "approved the deploy", why: "CI was green", undo: null },
          ],
        },
        "notice",
      ),
    );
    expect(screen.getByRole("button", { name: "Stop it: Started Lead picker" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume: Interrupted Eden" })).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(container.querySelector(".sec-label")).toBeNull();
  });
});

describe("a needs-you message", () => {
  it("offers a plan limit's go on in one click, and says what the hub says came of it", async () => {
    answer = (path) => (path.endsWith("/answer") ? ok({ done: "It stays paused: your plan is spent until Fri 14:00." }) : ok({}));
    show(
      said(
        "**Needs you.** Your weekly Claude plan is at 95% (your limit). I'm still coordinating what's running (3 sessions, 2 watches) but won't start new work. Raise the limit or say \"go on\" to continue; the plan resets Fri 14:00.",
        { item: { itemId: "go1", options: ["Go on"] } },
        "question",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Go on" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("You answered: Go on. It stays paused: your plan is spent until Fri 14:00."));
    expect(asked).toContainEqual({ method: "POST", path: "/api/desk/items/go1/answer", body: { answer: "Go on" } });
  });

  it("is set apart as the update's is, its notes faint", () => {
    const { container } = show(
      said(
        "**Needs you.** Should saved copies get the new wording too?\n\nHolding up: Billing is paused on this\n\nI'd say: Rewrite saved copies",
        { item: { itemId: "i2", recommendation: "Rewrite saved copies", options: ["Rewrite saved copies", "Only new ones"] } },
        "question",
      ),
    );
    expect(container.querySelector(".needs .sec-label")?.textContent).toBe("Needs you");
    expect(container.querySelector(".needs-q")?.textContent).toBe("Should saved copies get the new wording too?");
    expect(screen.getByText("Billing is paused on this").className).toContain("faint");
    expect(screen.getByRole("button", { name: "Rewrite saved copies" }).className).toContain("btn-blocked");
    expect(container.querySelector(".dm-action")).toBeNull();
  });

  it("has nothing to press when it asked nothing with answers", () => {
    show(said("**Needs you.** Tell me which repo the export lives in.", { item: { itemId: "i3" } }, "question"));
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByText("Answer in this chat.")).toBeTruthy();
  });

  it("says how long a still-waiting one has waited, and drops one set aside", async () => {
    const { container } = show(
      said(
        "Still waiting on you: Rename the export? · 2 h · Reports is paused on this\n\nI won't bring this up again: it stays in what's open, where you can answer or drop it.",
        { item: { itemId: "i4", options: ["Yes", "No"], parked: true } },
        "question",
      ),
    );
    expect(container.querySelector(".needs .sec-label")?.textContent).toBe("Needs you · waiting 2 h");
    expect(container.querySelector(".needs-q")?.textContent).toBe("Rename the export?");
    expect(screen.getByText("Reports is paused on this").className).toContain("faint");
    fireEvent.click(screen.getByRole("button", { name: "Drop: Rename the export?" }));
    await waitFor(() => expect(screen.getByText("Dropped.")).toBeTruthy());
    expect(asked).toContainEqual({ method: "POST", path: "/api/desk/items/i4/drop", body: undefined });
  });
});

describe("a session's question in the chat", () => {
  it("is needs-you, said once and unboxed: the message says it, its answers follow", () => {
    const { container } = show(
      said(
        "acme-web asks: “Ship it?”\n\nCI is green and it wants to merge.",
        { questions: [{ messageId: "q1", sessionId: "s9", session: "acme-web", ask: "Ship it?", why: "CI is green and it wants to merge.", options: ["Yes"] }] },
        "question",
      ),
    );
    expect(container.querySelector(".needs .sec-label")?.textContent).toBe("Needs you");
    expect(container.querySelector(".needs-q")?.textContent).toBe("acme-web asks: “Ship it?”");
    expect(container.querySelector(".dm-question")?.className).toContain("dm-inline");
    expect(container.textContent?.match(/Ship it\?/g)).toHaveLength(1);
    expect(container.textContent?.match(/CI is green/g)).toHaveLength(1);
    expect(container.querySelector(".dm-action")).toBeNull();
  });
});

describe("cards in the boss's posts", () => {
  it("a request it gives you, and the suggestions an update carries, are inline too", () => {
    const { container, unmount } = show(
      said(
        "**Needs you.** acme-web waits on your answer to a request: run the migration",
        { item: { itemId: "i5" }, approvals: [{ sessionId: "s9", approvalId: "a1", summary: "run the migration" }] },
        "question",
      ),
    );
    expect(container.querySelector(".dm-approval")?.className).toContain("dm-inline");
    expect(container.querySelector(".dm-action")).toBeNull();
    unmount();
    const u = show(said("…", { ...UPDATE, suggestions: [{ id: "g1", text: "Restart acme-web", state: "open" }] }, "update"));
    expect(u.container.querySelector(".dm-suggestion")?.className).toContain("dm-inline");
    expect(u.container.querySelector(".dm-action")).toBeNull();
  });

  it("an ordinary reply's cards stay as they are", () => {
    const { container } = show(said("Here's where things are.", { approvals: [{ sessionId: "s9", approvalId: "a1", summary: "run the migration" }] }));
    expect(container.querySelector(".dm-approval")?.className).toContain("dm-action");
  });

  it("links only a web address", () => {
    const { container } = show(said("…", { update: { sessions: [{ sessionId: "x", name: "X", text: "did it", refs: [{ kind: "pr", id: "#1", url: "javascript:alert(1)" }] }] } }, "update"));
    expect(container.querySelector("a.ref")).toBeNull();
    expect(container.querySelector("span.ref")?.textContent).toBe("#1");
  });
});

describe("what is said once answered", () => {
  it("adds what the hub says came of it, never its plain acknowledgement", () => {
    expect(answeredText("Go on", "Going on. New work starts past your limit until Fri 14:00.")).toBe(
      "You answered: Go on. Going on. New work starts past your limit until Fri 14:00.",
    );
    expect(answeredText("Ship it?", "Kept at 95%.")).toBe("You answered: Ship it? Kept at 95%.");
    expect(answeredText("Go on", "Answered.")).toBe("You answered: Go on");
    expect(answeredText("Yes", " Sent. ")).toBe("You answered: Yes");
    expect(answeredText("Yes", "")).toBe("You answered: Yes");
  });
});

describe("reading the parts out of the words", () => {
  it("finds the recommended answer by the recommendation's words, or as the hub flags it", () => {
    const opts = ["Rewrite saved copies", "Only new ones"];
    expect(recommended(opts, "rewrite saved copies")).toBe("Rewrite saved copies");
    expect(recommended(opts, "I'd rewrite saved copies, so nobody gets resent the old wording.")).toBe("Rewrite saved copies");
    expect(recommended(["Yes", "No"], "Yes, no question")).toBeNull();
    expect(recommended(["No"], "Nothing to add")).toBeNull();
    expect(recommended(opts, null)).toBeNull();
    // Most of one option's words, clearly ahead of the rest.
    expect(closest(["Rewrite saved copies", "Only new ones"], "I'd rewrite the saved copies first")).toBe("Rewrite saved copies");
    // Close between two: none lit rather than the wrong one.
    expect(
      closest(
        ["Deactivate · leave the user empty", "Deactivate · I'll name the organisation", "Leave both as they are"],
        "deactivate the roles in (2). For (1), name the organisation if you know it, or leave it empty on staging for now.",
      ),
    ).toBeNull();
    expect(closest(["Yes", "No"], "")).toBeNull();
    expect(answerOptions(["A", { label: "B", recommended: true }], "A")).toEqual([
      { label: "A", recommended: false },
      { label: "B", recommended: true },
    ]);
  });

  it("splits a first sentence, a question's list, and a needs-you post", () => {
    expect(firstSentence("Done with code. Both PRs merged.")).toEqual(["Done with code.", "Both PRs merged."]);
    expect(firstSentence("no stop")).toEqual(["no stop", ""]);
    expect(readNeed("**Needs you.** Two records need a decision.\n1. A user with no org.\n2. An id with no user.")).toEqual({
      question: "Two records need a decision.",
      items: ["A user with no org.", "An id with no user."],
      rest: "",
    });
    expect(readNeedsPost("**Needs you.** Ship?\n\nHolding up: X\n\nI'd say: Yes\n\nAnd 2 more: say what's open?")).toEqual({
      text: "Ship?",
      age: null,
      holdingUp: "X",
      recommendation: "Yes",
      notes: ["And 2 more: say what's open?"],
    });
  });

  it("reads a decision's action, message and doing-nothing out of its line", () => {
    expect(decisionParts({ id: "1", text: "let acme-web wait", why: "CI is red" })).toMatchObject({ action: "Let acme-web wait.", why: "CI is red.", leftAlone: true, message: null });
    expect(decisionParts({ id: "1", text: "sent nothing", why: "" })).toMatchObject({ leftAlone: true, why: "" });
    expect(decisionParts({ id: "1", text: "let it wait", why: "x", kind: "acted" }).leftAlone).toBe(false);
    expect(decisionParts({ id: "1", text: "told it: “short”", why: "x" }).message).toBeNull();
    expect(decisionParts({ id: "1", text: "let the deploy wait", why: "x" }).leftAlone).toBe(true);
    expect(decisionParts({ id: "1", text: "left acme-web alone", why: "x" }).leftAlone).toBe(true);
    // Mentions waiting, but did something.
    expect(decisionParts({ id: "1", text: "Let it go ahead, then wait for review", why: "x" }).leftAlone).toBe(false);
    expect(decisionParts({ id: "1", text: "told it to wait for green CI", why: "x" }).leftAlone).toBe(false);
  });

  it("says what a refused decision didn't do, never as done or left alone", () => {
    const refused = { id: "1", text: "didn't do: start a session for the export ticket", action: "Didn't do it.", why: "Your weekly Claude plan is at 96%", message: null, kind: "refused" as const };
    expect(decisionParts(refused)).toEqual({
      action: "Didn't do: start a session for the export ticket.",
      why: "Your weekly Claude plan is at 96%.",
      message: null,
      leftAlone: false,
      refused: true,
    });
    expect(decisionParts({ ...refused, kind: "acted" })).toMatchObject({ action: "Didn't do it.", refused: false });
  });
});

describe("the catch-up", () => {
  const CATCH_UP: DeskExtras = {
    away: {
      since: "2026-11-12T21:00:00Z",
      until: "2026-11-12T22:40:00Z",
      headline: "Welcome back. One thing needs you. Billing migration finished.",
      finished: ["s1"],
      handled: "I handled 23 of 25 myself, 4 by your preferences.",
      parked: [{ itemId: "p1", text: "Rename the export?" }],
    },
    update: {
      sessions: [{ sessionId: "s1", name: "Billing migration", text: "finished: both fixes are in production." }],
      decisions: [
        { id: "cd1", text: "retried the deploy", why: "nothing had changed", at: "2026-11-12T21:12:00Z" },
        { id: "cd2", text: "said not yet to a second webhook", why: "you only asked for new leads", undo: "undo", at: "2026-11-12T21:40:00Z" },
      ],
      waiting: [{ itemId: "cw1", text: "Should it also handle deleted leads?", options: ["Yes, add it", "Not now"] }],
    },
  };

  it("follows the away line, opens with its headline and what was handled, then needs-you and what I did; no box", () => {
    const { container } = show(said("Welcome back. …", CATCH_UP, "away"));
    const divider = container.querySelector(".away-divider");
    expect(divider?.getAttribute("role")).toBe("separator");
    expect(divider?.textContent).toMatch(/^you were away \d\d:\d\d – \d\d:\d\d$/);
    expect(container.querySelector(".msg-kind")?.textContent?.trim()).toBe("while you were away");
    expect(screen.getByText(CATCH_UP.away!.headline!)).toBeTruthy();
    expect(screen.getByText("I handled 23 of 25 myself, 4 by your preferences.")).toBeTruthy();
    expect(container.querySelector(".needs")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Yes, add it" })).toBeTruthy();
    expect(container.querySelectorAll(".did .dec-time").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByRole("button", { name: /^Undo/ })).toHaveLength(1);
    // Order: head, needs you, what I did, set aside.
    const order = [".upd-head", ".needs", "[aria-label='What I did']", "[aria-label='Set aside']"].map((q) => container.querySelector(q));
    order.forEach((el) => expect(el).toBeTruthy());
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector(".dm-action")).toBeNull();
  });

  it("drops a parked item through the hub", async () => {
    show(said("Welcome back. …", CATCH_UP, "away"));
    fireEvent.click(screen.getByRole("button", { name: "Drop: Rename the export?" }));
    await waitFor(() => expect(screen.getByText("Dropped.")).toBeTruthy());
    expect(asked).toContainEqual({ method: "POST", path: "/api/desk/items/p1/drop", body: undefined });
  });

  it("has no away line on an ordinary message", () => {
    const { container } = show(said("Hello.", {}));
    expect(container.querySelector(".away-divider")).toBeNull();
  });
});

describe("pings to the hub", () => {
  it("say typing and presence as the hub reads them", async () => {
    const hub = useDesk.getState().hub!;
    answer = () => new Response(null, { status: 204 });
    await hub.dmTyping("desk");
    await hub.presence(true, "desk");
    expect(asked).toContainEqual({ method: "POST", path: "/api/desk/dm/desk/typing", body: undefined });
    expect(asked).toContainEqual({ method: "POST", path: "/api/desk/presence", body: { attending: true, dmOnScreen: "desk" } });
  });

  it("stop once an older hub says it hasn't the route; an unknown agent's 404, or an older hub's non-boss's, doesn't stop them", async () => {
    answer = (path) =>
      path.endsWith("/presence")
        ? new Response("", { status: 404 })
        : new Response(JSON.stringify({ error: path.includes("/scout/") ? "There is no boss by that name here." : "There is no agent by that name here." }), {
            status: 404,
          });
    const hub = new DeskHub(transport);
    await hub.presence(true, null);
    await hub.presence(true, null);
    await hub.dmTyping("scout");
    await hub.dmTyping("scout");
    await hub.dmTyping("gone");
    await hub.dmTyping("gone");
    expect(asked.filter((a) => a.path === "/api/desk/presence")).toHaveLength(1);
    expect(asked.filter((a) => a.path === "/api/desk/dm/scout/typing")).toHaveLength(2);
    expect(asked.filter((a) => a.path === "/api/desk/dm/gone/typing")).toHaveLength(2);
  });
});

describe("presence", () => {
  it("names the DM of this computer's hub on screen, and nothing else", () => {
    expect(dmOnScreen({ "dm:h1/desk": 1, "session:s1": 1 }, "h1")).toBe("desk");
    expect(dmOnScreen({ "dm:h2/scout": 1 }, "h1")).toBeNull();
    expect(dmOnScreen({ "dm:h1/desk": 0 }, "h1")).toBeNull();
    expect(dmOnScreen({ "dm:h1/desk": 1 }, undefined)).toBeNull();
  });
});

describe("an update the hub lays out (#280)", () => {
  const LAID: DeskExtras = {
    update: {
      decisions: [
        {
          id: "l1",
          text: "told web: “Please rebase on main and run the full suite before asking again, the flaky test is fixed now.”",
          action: "Sent web a message.",
          why: "Its branch was behind main.",
          message: "Please rebase on main and run the full suite before asking again, the flaky test is fixed now.",
          kind: "acted",
          undo: null,
          at: "2026-11-13T15:02:00Z",
        },
        { id: "l2", text: "let it wait", action: "Let web wait.", why: "CI was running.", message: null, kind: "left_alone", at: "2026-11-13T15:10:00Z" },
        { id: "l3", text: "let it wait", action: "Let web wait.", why: "CI was running.", message: null, kind: "left_alone", at: "2026-11-13T15:20:00Z" },
        { id: "l4", text: "you undid: the restart", action: "You undid the restart.", why: "You said so.", message: null, kind: "undone", at: "2026-11-13T15:30:00Z" },
      ],
      waiting: [
        { itemId: "n1", text: "Two staging records need a decision. 1. A user with no org. 2. An id with no user.", age: "1 h", options: ["Deactivate", "Leave both"] },
        { itemId: "n2", text: "Ship the beta tonight?", age: "5 min", options: ["Yes", "No"] },
      ],
      needsYou: [
        {
          itemId: "n1",
          question: "Two staging records need a decision before PR 3 can go.",
          items: ["A user with no organisation.", "An id with roles but no user."],
          recommendation: "Deactivate the roles; leave the user empty on staging.",
          options: [
            { label: "Deactivate", recommended: true },
            { label: "Leave both", recommended: false },
          ],
          notBlocking: "Not blocking: #566 doesn't depend on it.",
          age: "1 h",
        },
        { itemId: "n2", question: "Ship the beta tonight?", items: [], recommendation: "Yes", options: [{ label: "Yes", recommended: false }, { label: "No", recommended: false }], notBlocking: null, age: "5 min" },
      ],
    },
  };

  it("lays out what needs you from its fields, lighting only the answer it recommends", () => {
    const { container } = show(said("Update.", LAID, "update"));
    const needs = container.querySelectorAll(".needs");
    expect(needs).toHaveLength(2);
    expect(needs[0]!.querySelector(".needs-q")?.textContent).toBe("Two staging records need a decision before PR 3 can go.");
    expect([...needs[0]!.querySelectorAll(".needs-items li")].map((li) => li.textContent)).toEqual([
      "A user with no organisation.",
      "An id with roles but no user.",
    ]);
    expect(needs[0]!.textContent).toContain("Not blocking: #566 doesn't depend on it.");
    expect(screen.getByRole("button", { name: "Deactivate" }).className).toContain("btn-blocked");
    expect(screen.getByRole("button", { name: "Leave both" }).className).not.toContain("btn-blocked");
    // The hub said none is recommended: no button lit on a guess, though "Yes" matches its words.
    expect(screen.getByRole("button", { name: "Yes" }).className).not.toContain("btn-blocked");
  });

  it("shows each decision's short line, its message apart, and folds the times it left it alone", () => {
    const { container } = show(said("Update.", LAID, "update"));
    expect(screen.getByText("Sent web a message.")).toBeTruthy();
    expect(container.querySelector(".did")?.textContent).not.toContain("Please rebase");
    fireEvent.click(screen.getByRole("button", { name: /^The message/ }));
    expect(container.querySelector(".dec-message")?.textContent).toContain("Please rebase on main");
    expect(screen.getByRole("button", { name: /2 times I left it alone/ })).toBeTruthy();
    expect(screen.getByText("You undid the restart.")).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: /^Undo/ })).toHaveLength(0);
  });
});

describe("always, or just this time (H10)", () => {
  const ask = (itemId: string, generalizes?: string): DeskExtras => ({
    item: {
      itemId,
      question: "web wants to merge with CI red. Let it?",
      options: [
        { label: "Make it wait for green", recommended: true },
        { label: "Let it merge", recommended: false },
      ],
      generalizes,
    },
  });

  it("offers Always once answered, and keeps it as a preference from the item", async () => {
    show(said("**Needs you.** web wants to merge with CI red. Let it?", ask("g1", "When a session wants to merge with CI red"), "question"));
    expect(screen.queryByRole("button", { name: "Always" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Make it wait for green" }));
    expect(await screen.findByText("Always do this when a session wants to merge with CI red?")).toBeTruthy();
    answer = () => ok({ done: "From now on: when a session wants to merge with CI red, make it wait for green (for repo acme/web)." });
    fireEvent.click(screen.getByRole("button", { name: "Always" }));
    expect(
      await screen.findByText("From now on: when a session wants to merge with CI red, make it wait for green (for repo acme/web). It’s in the boss’s settings, to change or forget."),
    ).toBeTruthy();
    // Drawn again (scrolled away and back), it still says so.
    cleanup();
    show(said("**Needs you.** web wants to merge with CI red. Let it?", ask("g1", "When a session wants to merge with CI red"), "question"));
    expect(screen.getByText(/^From now on: when a session wants/)).toBeTruthy();
    // Kept by the hub from the item, with the answer given: never a rule
    // Desk writes itself.
    expect(asked.at(-1)).toEqual({ method: "POST", path: "/api/desk/items/g1/always", body: { then: "Make it wait for green" } });
    expect(asked.some((a) => a.path === "/api/desk/preferences")).toBe(false);
  });

  it("offers Always on what an update lays out too", async () => {
    const update: DeskExtras = {
      update: {
        needsYou: [
          {
            itemId: "g4",
            question: "web wants to merge with CI red. Let it?",
            items: [],
            recommendation: null,
            options: [{ label: "Make it wait for green", recommended: true }, { label: "Let it merge", recommended: false }],
            notBlocking: null,
            age: "2 min",
            generalizes: "When a session wants to merge with CI red",
          },
        ],
      },
    };
    show(said("Update.", update, "update"));
    fireEvent.click(screen.getByRole("button", { name: "Make it wait for green" }));
    fireEvent.click(await screen.findByRole("button", { name: "Always" }));
    await waitFor(() => expect(asked.at(-1)?.path).toBe("/api/desk/items/g4/always"));
  });

  it("keeps nothing for just this time, and offers nothing for an ask that settles no kind of case", async () => {
    show(said("**Needs you.** web wants to merge with CI red. Let it?", ask("g2", "a session wants to merge with CI red"), "question"));
    fireEvent.click(screen.getByRole("button", { name: "Let it merge" }));
    fireEvent.click(await screen.findByRole("button", { name: "Just this time" }));
    expect(screen.getByText("Just this time.")).toBeTruthy();
    expect(asked.filter((a) => a.path.endsWith("/always"))).toHaveLength(0);
    cleanup();

    show(said("**Needs you.** web wants to merge with CI red. Let it?", ask("g3"), "question"));
    fireEvent.click(screen.getByRole("button", { name: "Let it merge" }));
    await screen.findByText("You answered: Let it merge");
    expect(screen.queryByRole("button", { name: "Always" })).toBeNull();
  });
});

describe("the answer it recommends", () => {
  it("is guessed from its words only when the hub didn't lay the answers out", () => {
    expect(answerOptions([{ label: "Yes" }, { label: "No" }], "Yes").map((o) => o.recommended)).toEqual([true, false]);
    expect(answerOptions([{ label: "Yes", recommended: false }, { label: "No", recommended: false }], "Yes", true).map((o) => o.recommended)).toEqual([false, false]);
  });
});

describe("always, refused", () => {
  it("says the hub's reason in place, and the buttons stay", async () => {
    const extras: DeskExtras = { item: { itemId: "g9", question: "Merge with CI red?", options: ["Wait", "Merge"], generalizes: "a session wants to merge with CI red" } };
    show(said("**Needs you.** Merge with CI red?", extras, "question"));
    fireEvent.click(screen.getByRole("button", { name: "Wait" }));
    await screen.findByText("Always do this when a session wants to merge with CI red?");
    answer = () => new Response(JSON.stringify({ error: "Answer it first." }), { status: 400, headers: { "content-type": "application/json" } });
    fireEvent.click(screen.getByRole("button", { name: "Always" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Answer it first.");
    expect(screen.getByRole("button", { name: "Always" })).toBeTruthy();
  });
});

describe("the finished sessions an update speaks of", () => {
  const CLOSED: DeskExtras = {
    update: {
      headline: "3 closed.",
      brief: [],
      closed: [
        {
          kind: "closed",
          text: "Closed 3 finished sessions: web, api, docs.",
          sessions: [
            { sessionId: "s1", name: "web", why: "its PR #12 merged", decisionId: "c1", undo: "undo" },
            { sessionId: "s2", name: "api", why: "its ticket is done", decisionId: "c2", undo: "undo" },
            { sessionId: "s3", name: "docs", why: null, decisionId: "c3", undo: null },
          ],
        },
        {
          kind: "keptOpen",
          text: "Left 1 finished session open: billing (2 commits not pushed).",
          sessions: [{ sessionId: "s4", name: "billing", why: "2 commits not pushed" }],
        },
      ],
    },
  };

  it("are one line of what it closed, each name with an Undo that reopens it, and one of what it left open", async () => {
    const { container } = show(said("3 closed.", CLOSED, "update"));
    const rows = [...container.querySelectorAll(".closed-lines .brief-row")].map((r) => r.querySelector(".brief-text")!.textContent);
    expect(rows).toEqual(["Closed 3 finished sessions: webUndo, apiUndo, docs.", "Left 1 finished session open: billing (2 commits not pushed)."]);
    // One with no conversation to resume has no Undo.
    expect(screen.queryByRole("button", { name: "Undo: closed docs" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo: closed web" }));
    await waitFor(() => expect(asked).toContainEqual({ method: "POST", path: "/api/desk/decisions/c1/undo", body: undefined }));
    expect(await screen.findByText("reopened")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo: closed web" })).toBeNull();
  });

  it("are said by an older update's layout too, after what it did", () => {
    const { container } = show(said("…", { update: { ...UPDATE.update, closed: CLOSED.update!.closed } }, "update"));
    expect(container.querySelector(".closed-lines")?.textContent).toContain("Closed 3 finished sessions:");
  });
});

describe("a request to talk", () => {
  const ANSWERS = ["Allow once", "Allow for this pair", "No"];
  const buttons = () => screen.getAllByRole("button").map((b) => b.textContent);
  beforeEach(() => useChat.setState({ hubs: [{ id: "home", label: "This computer", url: "http://home", local: true } as never] }));
  afterEach(() => {
    useChat.setState({ hubs: [], hubFeatures: {} });
    useDesk.setState({ detached: false });
    resetNeeds();
    net.fetch.mockReset();
  });

  it("is only turned down on its item's card in the chat, which opens it to allow it", async () => {
    show(said("**Needs you.** Robin wants to talk to quill on far", { item: { itemId: "t1", options: ANSWERS } }, "question"));
    expect(buttons()).toEqual(["Open the request to allow it", "No", "Hold, I'll look"]);
    fireEvent.click(screen.getByRole("button", { name: "Open the request to allow it" }));
    expect(useNeedsYou.getState().picked).toEqual({ hubId: "home", id: "t1" });
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(() => expect(asked.find((a) => a.path === "/api/desk/items/t1/answer")?.body).toEqual({ answer: "No" }));
  });

  it("is only turned down where a boss's update lists it, laid out or not", () => {
    show(said("…", { update: { waiting: [{ itemId: "t2", text: "Robin wants to talk to quill", options: ANSWERS }] } }, "update"));
    expect(buttons()).not.toContain("Allow once");
    expect(buttons()).toContain("Open the request to allow it");
    cleanup();
    const laid = {
      itemId: "t3",
      question: "Robin wants to talk to quill",
      items: [],
      recommendation: null,
      options: ANSWERS.map((label) => ({ label, recommended: false })),
      notBlocking: null,
      age: "just now",
    };
    show(said("…", { update: { needsYou: [laid] } }, "update"));
    expect(buttons()).not.toContain("Allow for this pair");
    expect(buttons()).toContain("No");
    expect(buttons()).toContain("Open the request to allow it");
  });

  it("is known by its hub's list where the hub offers only No", () => {
    useNeedsYou.setState({ items: { home: [{ id: "t4", talk: { id: "x" } } as never] } });
    show(said("**Needs you.** Robin wants to talk to quill on far", { item: { itemId: "t4", options: ["No"] } }, "question"));
    expect(buttons()).toEqual(["Open the request to allow it", "No", "Hold, I'll look"]);
  });

  it.each([["the main window", false], ["a grid's own window, which follows no hub", true]])("is known by reading its hub's list when it offers only No, in %s", async (_, detached) => {
    useDesk.setState({ detached });
    net.fetch.mockResolvedValue({ ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => ({ items: [{ id: "t5", talk: { id: "x" } }] }) });
    if (!detached) useChat.setState({ hubFeatures: { home: new Set(["desk.needs_you"]) } });
    show(said("**Needs you.** Robin wants to talk to quill on far", { item: { itemId: "t5", options: ["No"] } }, "question"));
    await screen.findByRole("button", { name: "Open the request to allow it" });
    expect(buttons()).toEqual(["Open the request to allow it", "No", "Hold, I'll look"]);
    expect(net.fetch).toHaveBeenCalledTimes(1);
  });

  const listed = (items: unknown[]) => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => ({ items }) });
  const onlyNo = (itemId: string) => show(said("**Needs you.** Robin wants to talk to quill on far", { item: { itemId, options: ["No"] } }, "question"));

  it.each([
    ["before its chat has connected", {}],
    ["once its chat has said what the hub offers", { home: new Set(["desk.needs_you"]) }],
  ])("is looked for again in a grid's own window when its hub couldn't be read, until its row goes, %s", async (_, hubFeatures) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      useDesk.setState({ detached: true });
      useChat.setState({ hubFeatures });
      net.fetch.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
      net.fetch.mockResolvedValue(listed([{ id: "t6", talk: { id: "x" } }]));
      const first = onlyNo("t6");
      await vi.waitFor(() => expect(net.fetch).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(READ_EVERY_MS);
      expect(net.fetch).toHaveBeenCalledTimes(2);
      first.unmount();
      await vi.advanceTimersByTimeAsync(READ_EVERY_MS * 3);
      expect(net.fetch).toHaveBeenCalledTimes(2);
      net.fetch.mockReset();
      net.fetch.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(listed([{ id: "t6", talk: { id: "x" } }]));
      onlyNo("t6");
      await vi.waitFor(() => expect(net.fetch).toHaveBeenCalledTimes(1));
      expect(buttons()).not.toContain("Open the request to allow it");
      await vi.advanceTimersByTimeAsync(READ_EVERY_MS);
      expect(buttons()).toContain("Open the request to allow it");
      await vi.advanceTimersByTimeAsync(READ_EVERY_MS * 3);
      expect(net.fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is looked for with one read a minute, however many rows wait on it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      useChat.setState({ hubFeatures: { home: new Set(["desk.needs_you"]) } });
      net.fetch.mockRejectedValue(new Error("offline"));
      for (const id of ["t8", "t9"]) onlyNo(id);
      await vi.waitFor(() => expect(net.fetch).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(READ_EVERY_MS / 2);
      onlyNo("t10");
      await vi.waitFor(() => expect(net.fetch).toHaveBeenCalledTimes(2));
      await vi.advanceTimersByTimeAsync(READ_EVERY_MS / 2);
      expect(net.fetch).toHaveBeenCalledTimes(3);
      for (const reads of [4, 5]) {
        await vi.advanceTimersByTimeAsync(READ_EVERY_MS);
        expect(net.fetch).toHaveBeenCalledTimes(reads);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps what a newer read had when one begun before its hub's features were known answers last", async () => {
    let answerFirst: (r: unknown) => void = () => {};
    net.fetch.mockImplementationOnce(() => new Promise((r) => (answerFirst = r))).mockResolvedValue(listed([{ id: "t7", talk: { id: "x" } }]));
    const looked = lookForNeed("home", "t7");
    await vi.waitFor(() => expect(net.fetch).toHaveBeenCalledTimes(1));
    useChat.setState({ hubFeatures: { home: new Set(["desk.needs_you"]) } });
    await needsMoved(useChat.getState().hubs[0]!);
    answerFirst(listed([]));
    await looked;
    expect(useNeedsYou.getState().items.home?.map((n) => n.id)).toEqual(["t7"]);
  });

  it("reads no list for an item that offers more than No", async () => {
    show(said("**Needs you.** Ship it?", { item: { itemId: "o2", options: ["Yes", "No"] } }, "question"));
    await new Promise((r) => setTimeout(r));
    expect(net.fetch).not.toHaveBeenCalled();
  });

  it("leaves every other item all its answers", () => {
    show(said("**Needs you.** Ship it?", { item: { itemId: "o1", options: ["Allow once", "Allow for everyone", "No"] } }, "question"));
    expect(buttons()).toEqual(["Allow once", "Allow for everyone", "No", "Hold, I'll look"]);
  });
});
