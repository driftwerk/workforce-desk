import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { computer, item, need, request, workspace } from "../dev/data";
import type { HubAccount } from "../../src/chat/types";
import type { Need } from "../../src/hub/types";
import { NEEDS_FEATURE, type Need as Item } from "../../src/needs/api";
import { ready, view } from "../../src/floor/testing";

// Desk's page on the Mac and the phone's, each drawn from its own stores as
// they hold the same places: they list the same things.

vi.mock("../../src/restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));

const { useChat } = await import("../../src/chat/store");
const { useFloor } = await import("../../src/floor/store");
const { useNeedsYou, resetNeeds } = await import("../../src/needs/store");
const { NeedsPage } = await import("../../src/needs/NeedsPage");
const { useComputers } = await import("./computers");
const { useWorkspaces } = await import("./workspaces");
const { useLive, STALE } = await import("./live");
const { Needs } = await import("./screens/Needs");

const NOW = Date.parse("2026-12-26T09:00:00Z");
const HOUR = 3_600_000;
const ago = (hours: number, ahead = 0): string => new Date(NOW + ahead - hours * HOUR).toISOString();

interface Held {
  id: string;
  /** How far its clock is ahead. */
  ahead: number;
  needs: Need[];
  items: Item[];
  aside: Need[];
}

const session = (id: string, ask: string, over: Partial<Need> = {}): Need =>
  need(id, {
    ask,
    who: { kind: "session", id: `s-${id}`, name: id, engine: "claude" },
    answer: { kind: "decide", at: { kind: "session", sessionId: `s-${id}`, approvalId: id } },
    request: request("ls"),
    ...over,
  });
const batch = (id: string, over: Partial<Need> = {}): Need =>
  need(id, { ask: `archive ${id}`, answer: { kind: "decide", at: { kind: "batch", batch: id, requestIds: ["r"] } }, ...over });
const decides = (id: string, over: Partial<Item> = {}): Item => item(`decides-${id}`, { approval: { batch: id, card: "c", since: "" }, title: `Archive ${id}?`, since: ago(1), ...over });

const AHEAD = 5 * HOUR;

const PLACES: Held[] = [
  {
    id: "mac",
    ahead: 0,
    needs: [
      session("merge", "Run gh pr merge 362 --squash?", { since: ago(2) }),
      session("push", "Run `git push origin main`?", { since: ago(1) }),
      session("long", "Run cd web\nnpm test?", { since: ago(3) }),
      session("shops", "Which **shops** first?", { kind: "question", answer: { kind: "reply" }, options: ["All"], since: ago(4) }),
      batch("snoozed", { since: ago(5) }),
      batch("settled", { since: ago(6) }),
      batch("reopened", { since: ago(6.5) }),
      batch("ancient", { since: ago(80) }),
    ],
    items: [
      decides("snoozed", { state: "snoozed", snoozedUntil: ago(-10) }),
      decides("settled", { state: "answered", settledAt: ago(-0.1) }),
      decides("reopened", { state: "answered", settledAt: ago(1) }),
      item("reply", { kind: "followup", title: "Reply to [the auditors](https://example.com/a)", since: ago(1.5) }),
      item("promise", { kind: "promise", title: "Send the *notes*", since: ago(0.5) }),
      item("mail", { kind: "email", title: "Priya asks about `billing`", since: ago(2.5) }),
      item("blocks", { title: "Which plan?", blocking: true, since: ago(9) }),
      item("later", { title: "Rename the service", state: "snoozed", snoozedUntil: ago(-20), since: ago(30) }),
      item("done", { title: "All done", state: "answered", settledAt: ago(3) }),
      item("old", { title: "**Waiting on you:** merge `#341`?", since: ago(200) }),
    ],
    aside: [
      session("logo", "Keep the **old** logo?", { kind: "question", answer: { kind: "reply" }, since: ago(50) }),
      session("tax", "With or without tax?", { kind: "question", answer: { kind: "terminal" }, since: ago(7) }),
    ],
  },
  {
    id: "works",
    ahead: AHEAD,
    needs: [
      session("day", "Which plan?", { kind: "question", answer: { kind: "reply" }, since: ago(25, AHEAD) }),
      session("nearly", "Which name?", { kind: "question", answer: { kind: "reply" }, since: ago(23, AHEAD) }),
      batch("between", { since: ago(1.25, AHEAD) }),
      batch("gone", { since: ago(2, AHEAD) }),
    ],
    items: [decides("gone", { state: "answered", settledAt: ago(-0.1, AHEAD) })],
    aside: [session("tuesday", "Is Tuesday fine?", { kind: "question", answer: { kind: "reply" }, since: ago(8, AHEAD) })],
  },
];

const byPlace = <T,>(of: (place: Held) => T): Record<string, T> => Object.fromEntries(PLACES.map((p) => [p.id, of(p)]));

const floorOf = ({ ahead, needs, aside }: Held) => view({ asOf: ago(0, ahead), needs, setAside: aside });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal("fetch", () => new Promise(() => undefined));
  vi.setSystemTime(NOW);
  const hubs = PLACES.map(({ id }): HubAccount => ({ id, label: id, url: `https://${id}.example.com`, local: id === "mac", revision: "" }));
  resetNeeds();
  useChat.setState({ hubs, hubFeatures: byPlace(() => new Set([NEEDS_FEATURE])) });
  useFloor.setState({ hubs: byPlace((p) => ready(floorOf(p), { offset: p.ahead })), problems: {}, answered: {}, load: () => Promise.resolve() });
  useNeedsYou.setState({ items: byPlace((p) => p.items), reads: byPlace(() => null) });

  useComputers.setState({ list: [computer("mac")] });
  useWorkspaces.setState({ all: { hubs: [workspace("works")], joining: null, untold: [] } });
  useLive.setState({
    desks: byPlace((p) => ({ floor: floorOf(p), offset: p.ahead, items: p.items })),
    fresh: byPlace(() => ({ ...STALE, needs: "read" as const })),
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const textOf = (el: Element | null): string => el?.textContent?.trim() ?? "";

/** The Mac's page as it reads: each group by its name and count, and its
 *  titles, all of them opened. */
const onMac = (): { count: string; groups: [string, string[]][] } => {
  const { container } = render(<NeedsPage />);
  within(container)
    .getAllByRole("button", { expanded: false })
    .filter((b) => b.className === "need-group-toggle")
    .forEach((b) => fireEvent.click(b));
  const lines = [...container.querySelectorAll(".need-group-toggle, .need-line-title")];
  const groups = lines.reduce<[string, string[]][]>(
    (all, el) => (el.className === "need-group-toggle" ? [...all, [el.getAttribute("aria-label")!, []]] : [...all.slice(0, -1), [all.at(-1)![0], [...all.at(-1)![1], textOf(el)]]]),
    [],
  );
  return { count: /\d+ waiting/.exec(textOf(container))![0], groups };
};

const onPhone = (): ReturnType<typeof onMac> => {
  const { container } = render(<Needs />);
  within(container)
    .getAllByRole("button", { expanded: false })
    .forEach((b) => fireEvent.click(b));
  const groups = [...container.querySelectorAll("section.group")].map((g): [string, string[]] => [
    textOf(g.querySelector(".heading")).replace(/ (\d+)$/, " ($1)"),
    [...g.querySelectorAll(".need")].map((c) => c.getAttribute("aria-label")!),
  ]);
  return { count: /\d+ waiting/.exec(textOf(container.querySelector(".title")))![0], groups };
};

it("lists on the phone what the Mac lists of the same places: the same things, count, groups, order and titles", () => {
  const mac = onMac();
  expect(mac).toMatchInlineSnapshot(`
    {
      "count": "14 waiting",
      "groups": [
        [
          "Approvals (5)",
          [
            "Approve pushing main to origin",
            "Wants to archive between",
            "Approve merging #362",
            "Run cd web ⏎ npm test",
            "Wants to archive reopened",
          ],
        ],
        [
          "Questions and decisions (3)",
          [
            "Which shops first?",
            "Which plan?",
            "Which name?",
          ],
        ],
        [
          "Follow-ups (2)",
          [
            "Send the notes",
            "Reply to the auditors",
          ],
        ],
        [
          "Messages and invitations (1)",
          [
            "Priya asks about billing",
          ],
        ],
        [
          "Older than a day (3)",
          [
            "Which plan?",
            "Wants to archive ancient",
            "Waiting on you: merge #341?",
          ],
        ],
        [
          "Snoozed (2)",
          [
            "Wants to archive snoozed",
            "Rename the service",
          ],
        ],
        [
          "Not needed (3)",
          [
            "With or without tax?",
            "Is Tuesday fine?",
            "Keep the old logo?",
          ],
        ],
      ],
    }
  `);
  expect(onPhone()).toEqual(mac);
});
