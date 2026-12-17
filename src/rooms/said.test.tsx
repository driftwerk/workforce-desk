import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import type { ChatMessage } from "../chat/types";
import { DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import type { DeskSocket, DeskTransport } from "../hub/transport";
import type { DeskExtras } from "../hub/types";
import { useUi } from "../shell/ui";
import { useBossUpdatesOf } from "./bossState";
import { Message } from "./Message";
import { settleHere, useSettled } from "./settled";
import { shownOf, tallyOf } from "./Said";

vi.mock("@workforce/rich", () => ({
  RichMarkdown: ({ text }: { text: string }) => text,
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve()),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emitTo: vi.fn(() => Promise.resolve()),
}));
const opened = vi.hoisted(() => vi.fn());
vi.mock("../overview/people", async (real) => ({
  ...(await real<object>()),
  openSession: opened,
}));

const transport: DeskTransport = {
  fetch: async () =>
    new Response(JSON.stringify({ done: "ok" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  socket: () => ({}) as DeskSocket,
};

beforeEach(() => {
  opened.mockReset();
  useDesk.setState({ hub: new DeskHub(transport) });
});
afterEach(() => {
  cleanup();
  useDesk.setState({ hub: null });
});

const post = (desk: DeskExtras): ChatMessage => ({
  id: "m1",
  role: "assistant",
  content: "the markdown an older Desk shows",
  at: "2026-11-16T09:00:00Z",
  status: "complete",
  tools: [],
  delivery: "update",
  desk,
});
const show = (m: ChatMessage) => render(<Message message={m} author="Desk" onSubmitForm={() => true} />);

describe("an update written like a teammate's (shape A)", () => {
  const A: DeskExtras = {
    update: {
      // What an older Desk reads, kept beside it.
      brief: [
        {
          sessionId: "s1",
          label: "MAN-632",
          items: [
            {
              id: "d0",
              kind: "done",
              action: "an old line",
              why: null,
              detail: null,
            },
          ],
        },
      ],
      said: [
        {
          kind: "finished",
          headline: "The Rust build fix is done: both changes are merged and the tickets are closed.",
          body: "The getrandom 0.4 switch (#632) merged at 07:49, after the library updates (#631). I marked the ticket and its follow-up Done and closed the session.",
          ids: ["MAN-632", "MAN-637"],
          notChecked: "Staging hadn't deployed #632 or #640 yet when I closed the sessions, and nothing is watching them now.",
          session: { sessionId: "s1", name: "MAN-632", closed: true },
          did: [
            {
              id: "d1",
              kind: "done",
              action: "Marked MAN-632 Done",
              why: "both changes merged",
              detail: null,
              undo: null,
            },
            {
              id: "d2",
              kind: "done",
              action: "Closed the session",
              why: "its work was merged",
              detail: null,
              undo: "undo",
            },
          ],
        },
      ],
    },
  };

  it("says the work in words, its ids in brackets after, what wasn't checked and its session", () => {
    show(post(A));
    expect(screen.getByText("The Rust build fix is done: both changes are merged and the tickets are closed.")).toBeTruthy();
    expect(screen.getByText("(MAN-632, MAN-637)")).toBeTruthy();
    expect(screen.getByText("Not checked")).toBeTruthy();
    expect(screen.queryByText("an old line")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Open the session (MAN-632, closed) ›",
      }),
    );
    expect(opened).toHaveBeenCalledWith("s1");
  });

  it("folds what the boss did, each with its Undo", () => {
    show(post(A));
    const did = screen.getByRole("button", { name: /What I did · 2/ });
    expect(screen.queryByText("Marked MAN-632 Done")).toBeNull();
    fireEvent.click(did);
    expect(screen.getByText("Marked MAN-632 Done")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo: Closed the session" })).toBeTruthy();
  });

  it("counts every decision in a folded run of what the boss did", () => {
    const work = A.update!.said![0]!;
    const run = {
      id: "d3",
      kind: "done" as const,
      action: "Allowed 16 edits and test runs",
      why: "the billing migration",
      detail: Array.from({ length: 16 }, (_, n) => `10:${String(n).padStart(2, "0")} Allowed an edit`).join("\n"),
      folded: 16,
    };
    show(post({ update: { ...A.update!, said: [{ ...work, did: [...work.did!, run] }] } }));
    expect(screen.getByRole("button", { name: /What I did · 18/ })).toBeTruthy();
  });
});

describe("a roundup (shape C)", () => {
  const C: DeskExtras = {
    update: {
      headline: "Two Mantis fixes are finished and merged; Cufflink is still paused.",
      roundup: {
        since: "2026-11-16T07:00:00Z",
        routine: 15,
        sections: [
          {
            key: "upToYou",
            title: "Up to you",
            lines: [
              {
                kind: "needs_you",
                headline: "Cufflink work has been paused since 21:10 last night, as you asked.",
                body: "Lift it when you're ready; until then the session only watches.",
                session: { sessionId: "s3", name: "Cufflink Migration" },
              },
            ],
          },
          {
            key: "decided",
            title: "Decided without you",
            lines: [
              {
                headline: "I told the Cufflink session to delete rebuildable build files on the devbox if free space falls under 50 GB",
                body: "Because it follows your standing disk clean-up preference.",
                at: "2026-11-16T08:56:00Z",
                session: { sessionId: "s3", name: "Cufflink Migration" },
                did: [
                  {
                    id: "d9",
                    kind: "done",
                    action: "Told it to clear build files",
                    why: null,
                    detail: "Told the session: “If the devbox drops under 50 GB, delete target/ and node_modules/.”",
                    undo: "undo",
                  },
                ],
              },
            ],
          },
          {
            key: "finished",
            title: "Finished",
            lines: [
              {
                kind: "finished",
                headline: "A bad key file can no longer print the secret key into the logs.",
                body: "Its test change (#640) is merged.",
                ids: ["MAN-636"],
                session: { sessionId: "s2", name: "MAN-636", closed: true },
              },
            ],
          },
        ],
      },
    },
  };

  it("leads with what matters most, then each section with its lines", () => {
    show(post(C));
    expect(screen.getByText("Two Mantis fixes are finished and merged; Cufflink is still paused.")).toBeTruthy();
    for (const title of ["Needs you", "What happened", "Decided without you", "Finished"]) expect(screen.getByRole("region", { name: title })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Worth knowing" })).toBeNull();
    const finished = screen.getByRole("region", { name: "Finished" });
    expect(within(finished).getAllByText("MAN-636")).toHaveLength(1);
    expect(within(finished).getByText(/A bad key file can no longer print the secret key into the logs\. Its test change/)).toBeTruthy();
    fireEvent.click(within(finished).getByRole("button", { name: "Open the session (MAN-636, closed)" }));
    expect(opened).toHaveBeenCalledWith("s2");
    expect(screen.getByText(/15 routine ones/)).toBeTruthy();
  });

  it("gives each decision its because, its words on asking, and its Undo, once unfolded", () => {
    show(post(C));
    const decided = screen.getByRole("region", { name: "Decided without you" });
    expect(within(decided).queryByRole("button", { name: /^Undo: / })).toBeNull();
    fireEvent.click(within(decided).getByRole("button", { name: /^1 thing Desk decided for you · I told the Cufflink session/ }));
    expect(within(decided).getByText(/standing disk clean-up preference/)).toBeTruthy();
    expect(within(decided).queryByText(/delete target/)).toBeNull();
    fireEvent.click(within(decided).getByRole("button", { name: "Why?" }));
    expect(within(decided).getByText(/delete target/)).toBeTruthy();
    expect(within(decided).getByRole("button", { name: /^Undo: / })).toBeTruthy();
  });

  it("leaves out a section with nothing in it", () => {
    const empty: DeskExtras = { update: { roundup: { since: "2026-11-16T07:00:00Z", sections: [{ key: "stillGoing", title: "Still going", lines: [] }] } } };
    show(post(empty));
    expect(screen.queryByRole("region", { name: "Still going" })).toBeNull();
  });

  // An hour of ordinary approvals in one session: one line behind "16
  // routine things · Show", each of them behind its "Show all".
  const allowed = (n: number) => ({
    id: `r${n}`,
    kind: "done" as const,
    action: "Allowed Billing Migration",
    why: `test edit ${n} in its worktree`,
    detail: null,
    undo: null,
    at: `2026-11-17T09:${String(5 + (n % 10)).padStart(2, "0")}:00Z`,
  });
  const run = {
    kind: "routine" as const,
    headline: "Allowed Billing Migration 16 times, 09:05–09:15: test and fixture edits, and local test runs, all in its worktree.",
    session: { sessionId: "s3", name: "Billing Migration" },
    did: Array.from({ length: 16 }, (_, n) => allowed(n)),
    at: "2026-11-17T09:05:00Z",
  };
  const hour: DeskExtras = {
    update: {
      headline: "One fix merged; sixteen ordinary steps allowed.",
      roundup: { ...C.update!.roundup!, routine: 16, runs: [run] },
    },
  };

  it("folds the routine into one line a run, behind Show", () => {
    show(post(hour));
    expect(screen.queryByText(/routine ones/)).toBeNull();
    expect(screen.queryByText(run.headline)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show ›" }));
    expect(screen.getByText(/16 routine things/)).toBeTruthy();
    expect(screen.getByText(run.headline)).toBeTruthy();
    expect(screen.queryByText(/test edit 3 in its worktree/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all ›" }));
    expect(screen.getAllByText("Allowed Billing Migration")).toHaveLength(16);
    expect(screen.getByText(/test edit 3 in its worktree/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Billing Migration ›" }));
    expect(opened).toHaveBeenCalledWith("s3");
  });

  it("keeps a routine piece of work in Still going as a line of its own", () => {
    const going: DeskExtras = {
      update: {
        roundup: {
          since: "2026-11-17T09:00:00Z",
          sections: [
            {
              key: "stillGoing",
              title: "Still going",
              lines: [{ kind: "routine", headline: "The nightly check ran again.", body: "Nothing changed since 08:00.", ids: ["MAN-650"], session: { sessionId: "s4", name: "Nightly" } }],
            },
          ],
        },
      },
    };
    show(post(going));
    const still = screen.getByRole("region", { name: "Still going" });
    expect(within(still).getByText(/Nothing changed since 08:00/)).toBeTruthy();
    expect(within(still).getByText("MAN-650")).toBeTruthy();
    expect(within(still).queryByRole("button", { name: "Show all ›" })).toBeNull();
  });

  // The 17:00 hour, its names changed: one entry a session, its decisions
  // under it, the notable ones always shown.
  const message = (n: number, notable = false) => ({
    id: `b${n}`,
    kind: "done" as const,
    action: notable ? "Started it again in manual mode" : "Sent it a message",
    why: `step ${n} of the merge plan`,
    detail: null,
    undo: "undo" as const,
    at: `2026-11-17T17:${String(56 - n).padStart(2, "0")}:00Z`,
    ...(notable ? { notable: true } : {}),
  });
  const billing = {
    kind: "routine" as const,
    headline: "Billing Migration · 14 decisions, 17:05–17:56",
    session: { sessionId: "s3", name: "Billing Migration" },
    // The notable one ninth, behind the four newest messages.
    did: Array.from({ length: 14 }, (_, n) => message(n, n === 8)),
    at: "2026-11-17T17:56:00Z",
    decisions: 14,
  };
  const lockdown = {
    kind: "routine" as const,
    headline: "Access Lockdown · 1 decision at 17:33",
    session: { sessionId: "s5", name: "Access Lockdown" },
    did: [{ id: "l1", kind: "done" as const, action: "Stopped it", why: "you asked", detail: null, undo: "undo" as const, notable: true }],
    decisions: 1,
  };
  const grouped: DeskExtras = {
    update: {
      headline: "15 decided without you.",
      roundup: { since: "2026-11-17T17:00:00Z", sections: [{ key: "decided", title: "Decided without you", lines: [billing, lockdown] }] },
    },
  };

  it("says what it decided as one entry a session, the notable ones always shown", () => {
    show(post(grouped));
    const decided = screen.getByRole("region", { name: "Decided without you" });
    fireEvent.click(within(decided).getByRole("button", { name: /^15 things Desk decided for you/ }));
    expect(within(decided).getByText(billing.headline)).toBeTruthy();
    expect(within(decided).getByText(lockdown.headline)).toBeTruthy();
    // Three newest messages and the notable one; ten more behind Show.
    expect(within(decided).getAllByText("Sent it a message")).toHaveLength(3);
    expect(within(decided).getByText("Started it again in manual mode")).toBeTruthy();
    expect(within(decided).getAllByRole("button", { name: /^Undo: / })).toHaveLength(5);
    fireEvent.click(within(decided).getByRole("button", { name: "10 more · Show ›" }));
    expect(within(decided).getAllByText("Sent it a message")).toHaveLength(13);
    expect(within(decided).getAllByRole("button", { name: /^Undo: / })).toHaveLength(15);
    fireEvent.click(within(decided).getByRole("button", { name: "Billing Migration ›" }));
    expect(opened).toHaveBeenCalledWith("s3");
  });

  it("shows the newest four and every notable one", () => {
    const of = (notable: number[], n: number) => Array.from({ length: n }, (_, k) => message(k, notable.includes(k)));
    expect(shownOf([])).toEqual({ shown: [], more: 0 });
    expect(shownOf(of([], 3)).more).toBe(0);
    expect(shownOf(of([], 6)).shown.map((i) => i.id)).toEqual(["b0", "b1", "b2", "b3"]);
    expect(shownOf(of([5], 6)).shown.map((i) => i.id)).toEqual(["b0", "b1", "b2", "b5"]);
    const many = shownOf(of([1, 2, 3, 4, 5], 7));
    expect([many.shown.map((i) => i.id), many.more]).toEqual([["b1", "b2", "b3", "b4", "b5"], 2]);
  });

  it("keeps the notable ones of what the boss did shown in a message right away", () => {
    const work = { kind: "progress" as const, headline: "The migration is waiting on CI.", session: billing.session, did: billing.did };
    show(post({ update: { said: [work] } }));
    fireEvent.click(screen.getByRole("button", { name: /What I did · 14/ }));
    expect(screen.getAllByText("Sent it a message")).toHaveLength(3);
    expect(screen.getByText("Started it again in manual mode")).toBeTruthy();
    expect(screen.getByRole("button", { name: "10 more · Show ›" })).toBeTruthy();
  });

  it("lists a run as one line when you asked for every decision", () => {
    const every: DeskExtras = {
      update: { roundup: { since: "2026-11-17T09:00:00Z", sections: [{ key: "decided", title: "Decided without you", lines: [run] }] } },
    };
    show(post(every));
    const decided = screen.getByRole("region", { name: "Decided without you" });
    fireEvent.click(within(decided).getByRole("button", { name: /^16 things Desk decided for you/ }));
    expect(within(decided).getByText(run.headline)).toBeTruthy();
    expect(within(decided).queryByRole("button", { name: "Why?" })).toBeNull();
    expect(within(decided).getByRole("button", { name: "Show all ›" })).toBeTruthy();
  });
});

describe("the roundup's card", () => {
  afterEach(() => useSettled.setState({ by: {} }));

  const clockOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const at = "2026-12-16T14:00:00Z";
  const card: DeskExtras = {
    update: {
      headline: "Billing export is merged. Staging only needs your yes.",
      roundup: {
        since: "2026-12-16T12:00:00Z",
        next: "2026-12-16T16:00:00Z",
        sections: [
          {
            key: "upToYou",
            title: "Up to you",
            lines: [{ kind: "needs_you", headline: "Deploy the billing export to staging?", session: { sessionId: "s1", name: "Billing export" } }],
          },
          {
            key: "finished",
            title: "Finished",
            lines: [
              { kind: "finished", headline: "Merged CSV and Parquet exports.", ids: ["PR #418"], session: { sessionId: "s1", name: "Billing export" }, at: "2026-12-16T13:12:00Z" },
              { kind: "finished", headline: "Fixed the race on the session cookie.", session: { sessionId: "s2", name: "Flaky login test" } },
            ],
          },
          { key: "worthKnowing", title: "Worth knowing", lines: [{ kind: "problem", headline: "Lint fails on the new docs.", session: { sessionId: "s3", name: "Docs sweep" } }] },
          {
            key: "stillGoing",
            title: "Still going",
            lines: [
              { kind: "progress", headline: "7 of 10 shards done.", session: { sessionId: "s4", name: "Search reindex" } },
              { kind: "progress", headline: "Templates written.", session: { sessionId: "s5", name: "Onboarding emails" } },
              { kind: "progress", headline: "Search index finished a turn: rebuilt the shard map", session: { sessionId: "s6", name: "Search index" } },
            ],
          },
        ],
      },
      needsYou: [
        {
          itemId: "n1",
          question: "Deploy the billing export to staging?",
          items: [],
          recommendation: null,
          options: [
            { label: "Deploy", recommended: true },
            { label: "Not yet", recommended: false },
          ],
          notBlocking: null,
          age: "25 min",
          sessionId: "s1",
        },
      ],
    },
  };
  const showCard = (extras: DeskExtras = card) =>
    render(<Message message={{ ...post(extras), at }} author="Sarah" onSubmitForm={() => true} />);

  it("says when it covers, when the next comes, its headline and its counts", () => {
    showCard();
    const roundup = screen.getByRole("article", { name: `Roundup, ${clockOf(at)}` });
    expect(within(roundup).getByText(`${clockOf("2026-12-16T12:00:00Z")} – ${clockOf(at)}`)).toBeTruthy();
    expect(within(roundup).getByText(`next ${clockOf("2026-12-16T16:00:00Z")}`)).toBeTruthy();
    expect(within(roundup).getByText("Billing export is merged. Staging only needs your yes.")).toBeTruthy();
    const counts = within(screen.getByRole("list", { name: "In this roundup" }))
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(counts).toEqual(["1 needs you", "2 finished", "1 worth knowing", "3 working"]);
  });

  it("lays out what needs you with its answers, once, and stops counting it once settled", () => {
    const { container } = showCard();
    expect(container.querySelectorAll(".rnd-needs .needs")).toHaveLength(1);
    expect(screen.getAllByText("Deploy the billing export to staging?")).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Deploy/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Not yet/ })).toBeTruthy();
    act(() => settleHere("n1", "you"));
    expect(screen.queryByText("1 needs you")).toBeNull();
    expect(screen.getByText(/settled by you/)).toBeTruthy();
  });

  it("says what waits on the Floor in its own words when needs-you is off", () => {
    const off: DeskExtras = {
      update: {
        headline: "Quiet hour.",
        roundup: {
          since: "2026-12-16T12:00:00Z",
          sections: [{ key: "upToYou", title: "Up to you", lines: [{ kind: "needs_you", headline: "2 things wait on you · on the Floor" }] }],
        },
      },
    };
    showCard(off);
    const needs = screen.getByRole("region", { name: "Needs you" });
    expect(within(needs).getByText("2 things wait on you · on the Floor")).toBeTruthy();
    expect(within(needs).queryByRole("button")).toBeNull();
    expect(screen.queryByRole("list", { name: "In this roundup" })).toBeNull();
  });

  it("says what happened a line a session, by its name, with its time, ids and link", () => {
    showCard();
    const finished = screen.getByRole("region", { name: "Finished" });
    const [billing] = within(finished).getAllByRole("listitem");
    expect(within(billing!).getByText("Billing export")).toBeTruthy();
    expect(within(billing!).getByText(clockOf("2026-12-16T13:12:00Z"))).toBeTruthy();
    expect(within(billing!).getByText("Merged CSV and Parquet exports.")).toBeTruthy();
    expect(within(billing!).getByText("PR #418")).toBeTruthy();
    fireEvent.click(within(billing!).getByRole("button", { name: "Open the session (Billing export)" }));
    expect(opened).toHaveBeenCalledWith("s1");
    const still = screen.getByRole("region", { name: "Still going" });
    expect(within(still).getByText("Search index")).toBeTruthy();
    expect(within(still).getByText("Finished a turn: rebuilt the shard map")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Worth knowing" })).toBeTruthy();
    const order = within(screen.getByRole("region", { name: "What happened" }))
      .getAllByRole("region")
      .map((r) => r.getAttribute("aria-label"));
    expect(order).toEqual(["Finished", "Worth knowing", "Still going"]);
  });

  it("reads a roundup with only its sections, as a group's boss on another hub sends it", () => {
    const plain: DeskExtras = {
      update: {
        headline: "1 finished.",
        roundup: { since: "2026-12-16T12:00:00Z", sections: [{ key: "finished", title: "Finished", lines: [{ kind: "finished", headline: "Docs sweep finished a turn: lint is green" }] }] },
      },
    };
    showCard(plain);
    expect(screen.getByText("Docs sweep finished a turn: lint is green")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Decided without you" })).toBeNull();
    expect(screen.queryByText(/^next /)).toBeNull();
  });

  it("says each line a session has in a section, its own and the hub's verbatim", () => {
    const twice: DeskExtras = {
      update: {
        headline: "Billing export is merged.",
        roundup: {
          since: "2026-12-16T12:00:00Z",
          sections: [
            {
              key: "finished",
              title: "Finished",
              lines: [
                { kind: "finished", headline: "Merged CSV and Parquet exports.", session: { sessionId: "s1", name: "Billing export" } },
                { kind: "finished", headline: "Moved the ticket to Done.", session: { sessionId: "s1", name: "Billing export" } },
              ],
            },
          ],
        },
      },
    };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    showCard(twice);
    const finished = screen.getByRole("region", { name: "Finished" });
    expect(within(finished).getAllByRole("listitem")).toHaveLength(2);
    expect(within(finished).getByText("Moved the ticket to Done.")).toBeTruthy();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("folds what it decided to one line in the boss's name, its headlines run together", () => {
    const decided: DeskExtras = {
      update: {
        roundup: {
          since: "2026-12-16T12:00:00Z",
          sections: [
            {
              key: "decided",
              title: "Decided without you",
              lines: [
                { headline: "Retried a timed-out build.", did: [{ id: "a", kind: "done", action: "Retried it", why: null, detail: null }] },
                { headline: "Picked Parquet over Avro.", did: [{ id: "b", kind: "done", action: "Picked it", why: null, detail: null }] },
              ],
            },
          ],
        },
      },
    };
    showCard(decided);
    const fold = screen.getByRole("button", { name: "2 things Sarah decided for you · Retried a timed-out build; Picked Parquet over Avro" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Picked Parquet over Avro.")).toBeTruthy();
  });

  it("counts each decision a line stands for", () => {
    const did = (id: string, folded?: number) => ({ id, kind: "done" as const, action: "Allowed it", why: null, detail: null, ...(folded ? { folded } : {}) });
    const roundup = {
      since: "2026-12-16T12:00:00Z",
      sections: [
        {
          key: "decided" as const,
          title: "Decided without you",
          lines: [
            { headline: "Retried a timed-out build", did: [did("a")] },
            { headline: "Billing · 3 decisions", decisions: 3, did: [did("b"), did("c"), did("d")] },
            { kind: "routine" as const, headline: "Allowed web 6 times", did: [did("e", 4), did("f", 2)] },
          ],
        },
      ],
    };
    expect(tallyOf(roundup, 0)).toEqual([{ key: "decided", n: 10, said: "decided for you" }]);
    expect(tallyOf(roundup, 2).map((t) => t.n)).toEqual([2, 10]);
  });

  it("ends, in a boss's one conversation, with how it reports and the way to change it", async () => {
    const settings = { needs_you: "roundup", problems: "roundup", finished: "roundup", progress: "ask", routine: "ask", stopped: "roundup" };
    const body = {
      settings: { ...settings, roundup: "2h", quiet_hours: "", quiet_needs_you: false, decisions: "important", also_to: [], working_notes: "off" },
      preset: "very_quiet",
      options: ["needs_you_off", "stopped", "working_notes", "very_quiet"],
      nextRoundup: null,
      held: { roundup: 0, kept: 0, needsYou: 0 },
      quietNow: false,
      store: "config",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL | string) => {
        const ours = new URL(String(input)).pathname === "/api/desk/boss/desk/updates";
        return new Response(JSON.stringify(ours ? body : {}), { status: ours ? 200 : 404, headers: { "content-type": "application/json" } });
      }),
    );
    useChat.setState({ hubs: [{ id: "local", label: "This computer", url: "http://127.0.0.1:1", local: true, revision: "t" }] });
    try {
      render(<Message message={{ ...post(card), at }} author="Desk" bossChat="local/desk" onSubmitForm={() => true} />);
      expect(await screen.findByText("Roundups every 2 h · working notes: off")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Change how Desk reports" }));
      expect(useUi.getState().agentTabs["local/desk"]).toBe("settings");
    } finally {
      vi.unstubAllGlobals();
      useBossUpdatesOf.setState({}, true);
    }
  });

  it("says nothing of how it reports outside a boss's one conversation", () => {
    show({ ...post(card), at });
    expect(screen.queryByRole("button", { name: /^Change how/ })).toBeNull();
  });
});
