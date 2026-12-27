import type { HubMessage } from "../../src/chat/history";
import { workspace } from "./data";
import type { Person, SharedHub } from "./hub";
import type { StubNative } from "./native";
import { RemoteHub } from "./remote";

// Threads for the browser: `?threads=list` (`end` scrolled to its end),
// `empty`, `search`, `older`, `none`, `thread`, `rich`, `notes`, `computer`,
// `refused` or `chat`, each with threads of
// every kind and length on a computer and on workspaces, one too old to list
// them and, for a search, one that doesn't answer.

const LISTS = ["desk.dm_threads", "desk.threads"];
const SEARCHES = [...LISTS, "desk.threads_search", "desk.search"];

const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

interface Seed {
  name: string | null;
  asked: string;
  replies: (string | Partial<HubMessage>)[];
  mark?: "needs" | "running" | "stopped" | "done";
  unread?: number;
  minutes: number;
  /** Its helper's answer, kept in main replying to the message it's on. */
  answer?: string;
}

const WORKS: Seed[] = [
  {
    name: "Fix the flaky upload test",
    asked: "Can you look at why the upload test fails one run in five?",
    replies: ["It only fails when the retry loop and the timeout race.", "Found it: the retry loop never waits between tries. The fix is two lines; shall I open a pull request?"],
    mark: "needs",
    unread: 2,
    minutes: 12,
    answer: "The fix is merged and the upload test has passed 40 runs in a row.",
  },
  {
    name: "Quarterly numbers for the shop, the warehouse and the three new stores opening in spring",
    asked: "Pull the quarterly numbers together",
    replies: ["Working through the warehouse export now, it has 41,000 rows."],
    mark: "running",
    minutes: 48,
  },
  { name: null, asked: "Tidy up the setup guide 🧹 — it still says to install the old way and nobody can follow it", replies: ["Done. I rewrote the first three steps and removed the old installer."], mark: "done", minutes: 60 * 26 },
  { name: "Late orders", asked: "Which orders are late?", replies: ["Two of them. Both leave tomorrow.", "The courier confirmed both."], minutes: 60 * 28 },
  { name: "Renew the domain", asked: "Remind me about the domain renewal", replies: ["I stopped here: the registrar wants a card I can’t see."], mark: "stopped", minutes: 60 * 24 * 6 },
];

const LEDGER: Seed[] = [
  {
    name: "Supplier invoices that don’t match the purchase orders",
    asked: "Check the invoices against the orders",
    replies: [
      "Three don’t match:\n\n1. **Paper order** — billed 4,200, ordered 3,900\n2. `INV-0042` charges delivery twice\n3. The toner invoice has no order at all\n\nThe export is at https://files.example.com/exports/invoices/2026/december/supplier-reconciliation-final-v3-with-every-column.csv",
      { text: "", attachments: [{ artifact_id: "f9", media_type: "application/pdf", filename: "Invoice reconciliation for every supplier, December.pdf", size: 2_400_000 }] },
      { text: "Shall I write to the paper supplier about the gap?", desk: { item: { itemId: "ask-1", question: "Write to the paper supplier?", options: [{ label: "Yes" }, { label: "Not yet" }] } } as HubMessage["desk"] },
    ],
    unread: 1,
    mark: "needs",
    minutes: 95,
  },
];

const HOME: Seed[] = [{ name: "Draft the newsletter", asked: "Draft this month’s newsletter", replies: ["Here is a first draft with the three stories you picked."], minutes: 30 }];

/** A thread search match as its hub says it: plain, and with each word marked. */
const hit = (mark: string) => ({ excerpt: mark.replace(/[\uE000\uE001]/g, ""), mark });

const words = (reply: string | Partial<HubMessage>): string => (typeof reply === "string" ? reply : (reply.text ?? ""));

/** Seeds `seeds` as `agent`'s threads, each on a message of the person's in
 *  its DM kept oldest first, the ids of those messages in `seeds`' order;
 *  listed with their answers among their replies where `repliesOnly`. */
const sow = (seeds: readonly Seed[], keep: (at: string, row: Partial<HubMessage>) => string, list: (threads: object[]) => void, repliesOnly = false): string[] => {
  const sown = new Map(
    [...seeds]
      .sort((a, b) => b.minutes - a.minutes)
      .map((t) => {
        const parent = keep("", { from: "user", text: t.asked, at: ago(t.minutes + 30) });
        t.replies.forEach((reply, i) => keep(parent, { ...(typeof reply === "string" ? { text: reply } : reply), at: ago(t.minutes + t.replies.length - i) }));
        return [t, parent] as const;
      }),
  );
  const parents = seeds.map((t) => sown.get(t)!);
  list(
    seeds.map((t, i) => ({
      parent: parents[i],
      replies: t.replies.length + (repliesOnly && t.answer ? 1 : 0),
      last_at: ago(t.minutes),
      authors: ["user", "agent"],
      name: t.name,
      mark: t.mark,
      anchor: { who: "user", text: t.asked, at: ago(t.minutes + 30) },
      snippet: t.replies.length ? { who: "agent", text: words(t.replies.at(-1)!), at: ago(t.minutes) } : null,
      unread: { count: t.unread ?? 0, for_you: t.unread ?? 0 },
    })),
  );
  return parents;
};

const onWorkspace = (hub: RemoteHub, agent: string, seeds: readonly Seed[]): string[] => {
  const parents = sow(
    seeds,
    (parent, row) => {
      hub.keep(parent ? `${agent}#${parent}` : agent, row);
      return hub.saidWith(parent ? `${agent}#${parent}` : agent).at(-1)!.id;
    },
    (threads) => (hub.threads[agent] = threads),
    hub.link.includes("desk.threads"),
  );
  seeds.forEach((t, i) => t.answer && hub.keep(agent, { text: t.answer, at: ago(5), mark: { told: true, in_reply_to: parents[i] } as HubMessage["mark"] }));
  return parents;
};

const onComputer = (hub: SharedHub, me: Person, agent: string, seeds: readonly Seed[]): string[] => {
  let n = 0;
  return sow(
    seeds,
    (parent, row) => {
      const at = parent ? `${agent}#${parent}` : agent;
      const id = `${agent}-thread-row-${++n}`;
      me.dms[at] = [...(me.dms[at] ?? (parent ? [] : hub.saidWith("sam", agent))), { id, from: "assistant", text: "", ...row }];
      return id;
    },
    (threads) => (hub.threads[agent] = threads),
  );
};

/** A workspace connected to this phone. */
const joined = (native: StubNative, id: string, name: string, link: string[]): RemoteHub => {
  const hub = new RemoteHub(id, [{ id: "scout", name: "Scout", default: true }, { id: "ledger", name: "Ledger" }], () => native.cut(id));
  hub.link = link;
  native.hubs.set(id, hub.as());
  native.setWorkspaces({ hubs: [...native.workspaces.hubs, workspace(id, { name })] });
  return hub;
};

/** Sets up `scene`, and what to do once the app is open. */
export const stageThreads = (scene: string, native: StubNative, hub: SharedHub, me: Person): (() => Promise<void>) => {
  hub.features.add("desk.dm_threads");
  const works = joined(native, "works", "Example Works", scene === "older" ? ["desk.dm_threads", "desk.search"] : SEARCHES);
  const empty = scene === "empty";
  const parents = empty ? [] : onWorkspace(works, "scout", WORKS);
  const ledger = empty ? [] : onWorkspace(works, "ledger", LEDGER);
  const home = empty ? [] : onComputer(hub, me, "desk", HOME);
  joined(native, "old", "Old Works and Partners Ltd", []);
  if (scene === "search") {
    const far = joined(native, "far", "Far Works", SEARCHES);
    far.fails = { status: 503, body: { error: "It’s restarting." } };
    const said = works.saidWith(`scout#${parents[0]}`);
    works.found = [
      {
        agent: "scout",
        parent: parents[0],
        name: WORKS[0]!.name,
        matches: [
          { id: said[1]!.id, at: said[1]!.at, who: { kind: "agent" }, kind: "reply", ...hit("Found it: the \uE000retry\uE001 \uE000loop\uE001 never waits between tries. The fix is two lines") },
          { id: said[0]!.id, at: said[0]!.at, who: { kind: "agent" }, kind: "reply", ...hit("It only fails when the \uE000retry\uE001 \uE000loop\uE001 and the timeout race.") },
        ],
      },
      { agent: "ledger", parent: "nowhere", name: "Retry the supplier export overnight", matches: [{ id: "l9", at: ago(60 * 50), who: { kind: "you" }, kind: "anchor", ...hit("Can you \uE000retry\uE001 the export overnight, the \uE000loop\uE001 stopped at row 900?") }] },
    ];
  }
  if (scene === "refused") works.does.push("busy");
  return async () => {
    const [{ push, show }, { setFindText }, { draftReply, replyIn }, { choose }] = await Promise.all([import("../src/nav"), import("../src/find"), import("../src/threads"), import("../src/chat")]);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 900));
    await settle();
    if (scene === "chat") {
      choose("works/scout");
      return show("chat");
    }
    show("threads");
    if (scene === "end") {
      await settle();
      return document.querySelector(".tabbed > .screen")?.scrollTo(0, 1e6);
    }
    if (scene === "search" || scene === "older" || scene === "none") {
      setFindText(scene === "none" ? "kangaroo invoices" : scene === "older" ? "orders" : "retry loop");
      return;
    }
    const at = (place: string, agent: string, parent: string, find?: { q: string; at: string }) => push({ page: "thread", computer: place, agent, parent, ...(find ? { find } : {}) });
    if (scene === "thread") at("works", "scout", parents[0]!, { q: "retry loop", at: works.saidWith(`scout#${parents[0]}`)[1]!.id });
    if (scene === "notes") {
      works.threads.scout = [{ parent: parents[3], replies: 0, last_at: ago(3), authors: [], name: "Late orders", anchor: { who: "user", text: WORKS[3]!.asked, at: ago(60) } }];
      works.dms[`scout#${parents[3]}`] = [{ id: "note-1", from: "assistant", text: "Checked the courier’s page.", at: ago(3), mark: { note: true } as HubMessage["mark"] }];
      at("works", "scout", parents[3]!);
    }
    if (scene === "rich") at("works", "ledger", ledger[0]!);
    if (scene === "computer") at("mac", "desk", home[0]!);
    if (scene === "refused") {
      at("works", "scout", parents[1]!);
      await settle();
      draftReply(`works/scout#${parents[1]}`, "Leave the warehouse for now and send me what you have");
      await replyIn(`works/scout#${parents[1]}`, "Scout");
    }
  };
};
