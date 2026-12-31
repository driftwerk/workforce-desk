import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBoard } from "../board/store";
import type { ChatMessage } from "../chat/types";
import { useHubLayout } from "../groups/hubLayout";
import { DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import type { DeskSocket } from "../hub/transport";
import type { MentionedUpdate, NeedsYou, Roundup, Said, Ticket } from "../hub/types";
import { Message } from "./Message";
import { gather, LEAD_CHARS, leadOf, plainWords, workOf } from "./roundup";
import { settleHere, useSettled } from "./settled";

// The real markdown renderer, not the stand-in other tests use: what the
// card shows must never be markdown raw.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emitTo: vi.fn(() => Promise.resolve()) }));

const RAW = /\*\*|\]\(|^#|## |`|https?:\/\/|\|/m;
const grouped = (...groups: [string, string[]][]) => ({
  groups: groups.map(([name, sessions]) => ({ id: name, name, collapsed: false, items: sessions.map((s) => `session:${s}`) })),
  ungrouped: { collapsed: false, items: [] },
});

beforeEach(() => {
  useDesk.setState({ hub: new DeskHub({ fetch: async () => new Response("{}"), socket: () => ({}) as DeskSocket }) });
});
afterEach(() => {
  cleanup();
  useDesk.setState({ hub: null });
  useHubLayout.setState({ layout: null });
  useBoard.setState({ tickets: {} });
  useSettled.setState({ by: {} });
});

const line = (session: string, headline: string, over: Partial<Said> = {}): Said => ({ kind: "progress", headline, session: { sessionId: session, name: session }, ...over });
const need = (itemId: string, question: string, sessionId: string): NeedsYou => ({
  itemId,
  question,
  sessionId,
  items: [],
  recommendation: null,
  options: [{ label: `Yes to ${itemId}`, recommended: true }],
  notBlocking: null,
  age: "5 min",
});
const show = (update: Omit<MentionedUpdate, "roundup">, sections: Partial<Record<Roundup["sections"][number]["key"], Said[]>> = {}, over: Partial<Roundup> = {}) => {
  const roundup: Roundup = { since: "2026-12-16T09:00:00Z", sections: Object.entries(sections).map(([key, lines]) => ({ key: key as Roundup["sections"][number]["key"], title: key, lines })), ...over };
  const message: ChatMessage = { id: "m1", role: "assistant", content: "", at: "2026-12-16T12:30:00Z", status: "complete", tools: [], delivery: "update", desk: { update: { ...update, roundup } } };
  return render(<Message message={message} author="Desk" onSubmitForm={() => true} />);
};
const part = (name: string) => within(screen.getByRole("region", { name }));
const inside = (button: HTMLElement) => document.getElementById(button.getAttribute("aria-controls")!)!;

const LONG = `**Billing export is merged.** Staging [is next](https://example.com/staging).

1. **Search:** the rebuild ran out of disk, see [PR 418](https://example.com/pull/418).
2. **Help pages:** \`docs/intro_page_one.md\` is rewritten.

## Later

Nothing else is blocked.`;

describe("words of any length and kind", () => {
  it("reads markdown as plain words, and keeps the underscores of a name", () => {
    expect(plainWords("## **Done:** _all_ of [PR 418](https://example.com/a_(b)) in `snake_case_name`, max_disk_use and ~~old~~")).not.toMatch(RAW);
    expect(plainWords("**Done:** snake_case_name and _this_ [PR 418](https://example.com/418)")).toBe("Done: snake_case_name and this PR 418");
    expect(plainWords("See https://example.com/a/very/long/path?x=1 now")).toBe("See example.com now");
    expect(plainWords("**Cut before it clos")).toBe("Cut before it clos");
    expect(plainWords("2 * 3 * 4")).toBe("2 * 3 * 4");
  });

  it("leads with what is short whole, and asks nothing more", () => {
    expect(leadOf("Two fixes merged. Staging needs your yes.")).toEqual({ lead: "Two fixes merged. Staging needs your yes.", more: null });
    expect(leadOf("**Two** fixes merged.")).toEqual({ lead: "Two fixes merged.", more: null });
    expect(leadOf("")).toEqual({ lead: "", more: null });
  });

  it("keeps all it leaves out: later paragraphs, a cut sentence, where a link goes", () => {
    expect(leadOf("First.\n\n- a\n- b")).toEqual({ lead: "First.", more: "- a\n- b" });
    expect(leadOf("Merged [PR 418](https://example.com/418).").more).toContain("https://example.com/418");
    const sentences = "The export is merged and every check on it is green. ".repeat(8).trim();
    const read = leadOf(sentences);
    expect(read.lead.length).toBeLessThanOrEqual(LEAD_CHARS);
    expect(read.lead.endsWith("green.")).toBe(true);
    expect(read.more).toBe(sentences);
    const endless = "word ".repeat(200).trim();
    expect(leadOf(endless).lead).toMatch(/word…$/);
    expect(leadOf(endless).more).toBe(endless);
  });

  it("never leads with a list's number, a rule or code", () => {
    expect(leadOf("1. Billing is merged.\n2. Search is next.")).toEqual({ lead: "Billing is merged.", more: "2. Search is next." });
    expect(leadOf("---\n# Morning\nAll quiet.").lead).toBe("Morning");
    expect(leadOf("| a | b |\n|---|---|\n| 1 | 2 |\n\nTwo rows moved.")).toMatchObject({ lead: "Two rows moved." });
    expect(leadOf("| a | b |\n|---|---|\n| 1 | 2 |").lead).toBe("Details");
    expect(leadOf("```\nmake\n```")).toEqual({ lead: "Details", more: "```\nmake\n```" });
  });
});

describe("the pieces of work", () => {
  const ticket = (id: string, title: string, session: string, over: Partial<Ticket> = {}) =>
    ({ id, key: id.toUpperCase(), title, state: "doing", updatedAt: "2026-12-16T09:00:00Z", assignee: { kind: "session", id: session }, links: [], ...over }) as unknown as Ticket;
  const at = (id: string) => ({ sessionId: id, name: id });

  it("are the sidebar's groups, else a session's ticket, finished or not, else the session", () => {
    const tickets = { t1: ticket("t1", "Export to **CSV**", "s3", { state: "done" }), t2: ticket("t2", "Dropped", "s4", { state: "dropped" }) };
    const of = workOf(["s1", "s2", "s3", "s4"], grouped(["Billing", ["s1", "s2"]]), tickets);
    expect(of(at("s1"))).toEqual(of(at("s2")));
    expect(of(at("s1")).name).toBe("Billing");
    expect(of(at("s3"))).toMatchObject({ name: "Export to CSV", ticket: "T1" });
    expect(of(at("s4")).name).toBe("s4");
    expect(of(null).name).toBe("Everything else");
  });

  it("are the sessions when one group holds them all", () => {
    const of = workOf(["s1", "s2"], grouped(["Billing", ["s1", "s2"]]), {});
    expect([of(at("s1")).name, of(at("s2")).name]).toEqual(["s1", "s2"]);
  });

  it("keep their order, what is about none last", () => {
    const works = gather(["-", "b", "a", "b"], (x) => ({ key: x === "-" ? "other" : x, name: x }));
    expect(works.map((w) => [w.work.key, w.items.length])).toEqual([["b", 2], ["a", 1], ["other", 1]]);
  });
});

describe("the roundup's card, read at a glance", () => {
  it("says a long markdown headline as a short lead, the rest laid out on asking", () => {
    const { container } = show({ headline: LONG });
    expect(container.querySelector(".rnd-headline")!.textContent).toBe("Billing export is merged. Staging is next.");
    expect(container.textContent).not.toMatch(RAW);
    const ask = screen.getByRole("button", { name: /^Read the full message/ });
    expect(ask.getAttribute("aria-expanded")).toBe("false");
    expect(inside(ask).hidden).toBe(true);
    expect(container.textContent).not.toContain("Nothing else is blocked.");
    fireEvent.click(ask);
    expect(ask.getAttribute("aria-expanded")).toBe("true");
    const rest = inside(ask);
    expect(rest.hidden).toBe(false);
    expect(rest.querySelectorAll("ol > li")).toHaveLength(2);
    expect(rest.querySelector("strong")).toBeTruthy();
    expect(within(rest).getByText("PR 418").closest("a")).toBeTruthy();
    expect(rest.textContent).toContain("Nothing else is blocked.");
    expect(container.textContent).not.toMatch(RAW);
  });

  it("keeps a very long headline short, with every word of it behind", () => {
    const { container } = show({ headline: `${"The export moved on a little more and nothing broke. ".repeat(60)}The very end.` });
    expect(container.querySelector(".rnd-headline")!.textContent!.length).toBeLessThanOrEqual(LEAD_CHARS);
    const ask = screen.getByRole("button", { name: /^Read the full message/ });
    fireEvent.click(ask);
    expect(inside(ask).textContent).toContain("The very end.");
  });

  it("gathers sessions of one group on one line, shows the first few and counts the rest", () => {
    act(() => useHubLayout.setState({ layout: grouped(["Billing", ["a1", "a2"]]) }));
    const others = Array.from({ length: 9 }, (_, n) => line(`w${n}`, `Step ${n} is done.`));
    show({}, { finished: [line("a1", "Merged the export.", { kind: "finished" })], stillGoing: [line("a2", "Writing its tests."), ...others], worthKnowing: [line("p1", "Lint fails.", { kind: "problem" })] });
    const happened = part("What happened");
    expect(happened.getByText("1 to know about · 1 finished · 10 in progress")).toBeTruthy();
    const heads = () => happened.getAllByRole("button").filter((b) => b.className === "rnd-work-head");
    expect(heads()).toHaveLength(5);
    expect(heads()[0]!.textContent).toContain("Lint fails.");
    expect(heads()[1]!.textContent).toMatch(/Billing.*1 finished · 1 in progress.*Merged the export\./);
    fireEvent.click(heads()[1]!);
    expect(within(inside(heads()[1]!)).getByText("Writing its tests.")).toBeTruthy();
    expect(within(inside(heads()[1]!)).getByText("a2")).toBeTruthy();
    const more = happened.getByRole("button", { name: /^Show 6 more pieces of work/ });
    fireEvent.click(more);
    expect(heads()).toHaveLength(11);
    expect(more.getAttribute("aria-expanded")).toBe("true");
  });

  it("says so when nothing needs you", () => {
    show({ headline: "Quiet." }, { finished: [line("s1", "Merged.", { kind: "finished" })] });
    expect(screen.getByText("Nothing needs you")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
  });

  it("counts everything that needs you, the hub's own lines too, each question once", () => {
    const upToYou = [line("s1", "Deploy to staging?", { kind: "needs_you" }), line("s1", "Pick a **plan** for the cluster.\n\n- Small\n- Large", { kind: "needs_you" })];
    const { container } = show({ needsYou: [need("n1", "Deploy to staging?", "s1"), need("n2", "Keep the old columns?", "s2")] }, { upToYou });
    expect(part("Needs you").getByText("2 waiting · 1 for you")).toBeTruthy();
    const [first, second] = part("Needs you").getAllByRole("button");
    expect(first!.textContent).toMatch(/^s1.*1 waiting · 1 for you.*Deploy to staging\?$/);
    expect(second!.textContent).toMatch(/1 waiting.*Keep the old columns\?$/);
    fireEvent.click(first!);
    const asks = within(inside(first!));
    expect(asks.getAllByText("Deploy to staging?")).toHaveLength(1);
    expect(asks.getByRole("button", { name: /Yes to n1/ })).toBeTruthy();
    expect(asks.getByText("Pick a plan for the cluster.")).toBeTruthy();
    fireEvent.click(asks.getByRole("button", { name: /^Read more/ }));
    expect(asks.getByText("Large")).toBeTruthy();
    expect(container.textContent).not.toMatch(RAW);
    act(() => settleHere("n2", "you"));
    expect(part("Needs you").getByText("1 waiting · 1 for you", { selector: ".rnd-sec-count" })).toBeTruthy();
    expect(second!.textContent).toContain("Settled");
  });

  it("keeps what was opened when it is folded and opened again", () => {
    show({ needsYou: [need("n1", "Deploy?", "s1")] });
    const head = part("Needs you").getByRole("button");
    fireEvent.click(head);
    const card = inside(head).querySelector(".needs");
    fireEvent.click(head);
    expect(inside(head).hidden).toBe(true);
    fireEvent.click(head);
    expect(inside(head).querySelector(".needs")).toBe(card);
  });

  it("lays out everything said inside a question and a decision: no address, mark or run-together list", () => {
    const md = (what: string) => `**${what}** is in [PR 418](https://example.com/${what}).\n\n## Next\n\n1. First ${what}\n2. Second ${what}`;
    const asked: NeedsYou = { ...need("n1", md("question"), "s1"), items: [md("item")], recommendation: md("advice"), notBlocking: md("note"), detail: md("reason"), options: [{ label: "**Yes**", recommended: true }] };
    const did = { id: "d1", kind: "done" as const, action: md("action"), why: "see [it](https://example.com/why)", detail: md("sent"), undo: null };
    const decided: Said[] = [
      { headline: md("decision"), body: md("because"), did: [did] },
      { headline: md("several"), decisions: 1, did: [did] },
    ];
    const { container } = show({ needsYou: [asked] }, { decided });
    // Opens all there is to open, until nothing is left closed.
    for (let closed; (closed = container.querySelector<HTMLElement>('.rnd-card button[aria-expanded="false"]')); ) {
      expect(container.textContent).not.toMatch(RAW);
      fireEvent.click(closed);
    }
    expect(container.textContent).not.toMatch(RAW);
    for (const what of ["question", "item", "advice", "note", "reason", "decision", "because", "several", "action", "sent"]) {
      expect(container.querySelector(`a[href="https://example.com/${what}"]`), what).toBeTruthy();
      expect(screen.getAllByText(`Second ${what}`).every((e) => e.closest("li")), what).toBe(true);
    }
    expect(container.querySelector('a[href="https://example.com/why"]')).toBeTruthy();
    expect(screen.getByRole("button", { name: "Yes" })).toBeTruthy();
    expect(screen.getByText("I'd say:").parentElement!.textContent).toBe("I'd say: advice is in PR 418.");
  });

  it("draws an old roundup: no sessions, times, next or runs, and markdown in its lines", () => {
    const old = { finished: [{ headline: "**Docs** are done, see [the page](https://example.com/docs)." }], decided: [{ headline: "Retried `build` for **web**." }], stillGoing: [{ headline: "Search goes on." }] };
    const { container } = show({ headline: "1 finished." }, old, { routine: 3 });
    expect(screen.getByRole("article", { name: /^Roundup/ })).toBeTruthy();
    const other = part("What happened").getByRole("button", { name: /^Updates/ });
    fireEvent.click(other);
    expect(within(inside(other)).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: /^1 thing Desk decided for you · Retried build for web$/ }));
    expect(screen.getByText(/3 routine ones/)).toBeTruthy();
    expect(container.textContent).not.toMatch(RAW);
  });
});
