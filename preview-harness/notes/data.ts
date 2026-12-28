// A boss's DM, made up and messy on purpose: working notes between and
// after what it tells you (some long, with tables and code), its words to
// you, a card, a question, your own words, and notice rows its hub weighed
// routine and important.

const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

const said = (id: string, from: string, text: string, at: number, mark?: Record<string, unknown>) => ({ id, from, text, at: ago(at), ...(mark ? { mark } : {}) });

const note = (id: string, text: string, at: number, turn: string) => said(id, "agent", text, at, { note: true, turn });
const told = (id: string, text: string, at: number, turn: string) => said(id, "agent", text, at, { told: true, turn });

const TABLE = `Checked the open PRs against main:

| PR | Checks | Reviews | Conflicts |
| --- | --- | --- | --- |
| #482 config loader | 9/12 | 1 | no |
| #486 drop old flags | 12/12 | 2 | yes |
| #490 retry budget | 12/12 | 0 | no |

Next: rebase #486, leave #490 for review.`;

const CODE = "Reading the scheduler config:\n\n```toml\n[digest]\nevery = \"1w\"\nreplicas = 2\nlock = false\n```\n\nThe lock is off, so both replicas send.";

const FORM = "Pick when the migration runs:\n\n```wf-form\n" +
  JSON.stringify({ title: "Quarry migration", fields: [{ name: "when", label: "When", type: "select", options: ["18:00 today", "07:00 tomorrow", "Hold it"] }] }) +
  "\n```";

export const BOSS_HISTORY = [
  said("u-1", "user", "why did the weekly digest go out twice on monday?", 180),
  note("n-1", "Looking at Monday's scheduler log.", 179, "t-1"),
  note("n-2", CODE, 178, "t-1"),
  told("t-1-told", "Two schedulers ran after Monday's restart and each sent the digest once. I've turned the lock on, so only one sends from now on.", 177, "t-1"),
  note("n-3", "Done. Lock on, one replica sends.", 176, "t-1"),
  said("x-1", "agent", "Turn finished · 3 tools", 176, { noticed: true, notice: "turn_end", weight: "routine" }),
  said("u-2", "user", "ok. can you merge whatever larkspur PRs are green and rebase the rest", 120),
  note("n-4", "Listing the open PRs.", 119, "t-2"),
  note("n-5", TABLE, 118, "t-2"),
  note("n-6", "Rebasing #486 in a session.", 117, "t-2"),
  told("t-2-told", "Merged **#490** and **#482**. **#486** conflicted with main, so a session is rebasing it now.", 110, "t-2"),
  note("n-7", "Watching the rebase session.", 109, "t-2"),
  said("x-2", "agent", "The rebase session stopped: the push was refused.", 100, { noticed: true, notice: "failed", weight: "important" }),
  note("n-8", "Rebase pushed; CI started.", 60, "t-3"),
  note("n-9", "CI at 9 of 12.", 40, "t-3"),
  said("u-3", "user", "ship the quarry release tonight if the checks are green", 30),
  note("n-10", "Checks are green. The migration locks the orders table for ~40 s; asking.", 29, "t-4"),
  said("c-1", "agent", FORM, 28, { note: true, turn: "t-4" }),
  told("q-1", "Before I ship: the migration locks the orders table for about 40 seconds. Is 18:00 OK, when traffic is lowest?", 27, "t-4"),
  note("n-11", "Waiting on the answer before running the migration.", 26, "t-4"),
  said("u-4", "user", "18:00 is fine", 10),
  note("n-12", "Scheduling the migration for 18:00.", 9, "t-5"),
  note("n-13", "Scheduled. Nothing else to do until then.", 8, "t-5"),
];

/** A turn of its own while the DM is open: it says a working note as it
 *  goes and runs tools. */
export const LIVE_FRAMES = [
  { type: "stream_start" },
  { type: "stream_delta", content: "Reading the deploy log for the 18:00 window, then I'll check the " },
  { type: "stream_delta", content: "orders table's lock time against last week's." },
  { type: "tool_start", content: "crew.work" },
  { type: "tool_end", content: "crew.work" },
  { type: "tool_start", content: "sessions.read" },
];

const CLOSING = "The 18:00 deploy held the orders table's lock for 41 s, against 3 s last week: its migration rebuilt the index.";

/** The live turn's end, its closing words told you after it ends, as a
 *  hub whose push is slower than the turn's own frames sends them. */
export const ENDED_FRAMES = [
  { type: "tool_end", content: "sessions.read" },
  { type: "stream_start" },
  { type: "stream_delta", content: CLOSING },
  { type: "stream_end" },
  { type: "turn_end", id: "reply-1" },
  { type: "message", content: CLOSING, id: "reply-1" },
];

/** What a form asks on one card: five questions, answered together. */
const QUESTIONS = [
  { key: "region", question: "Which region does the export run in?", options: ["EU", "US"] },
  { key: "extras", question: "Which extras should it keep?", options: ["Alerts", "Backups", "Logs"], multi: true },
  { key: "name", question: "What is the export called?" },
  { key: "when", question: "When should it run?", options: ["Nightly", "Hourly", "On demand"] },
  { key: "owner", question: "Who looks after it when it fails?" },
];

/** The same DM with D1's cases (scene=d1): your messages whose threads
 *  hold no reply, one reply, or a helper working with none yet, a working
 *  note between them, and a form of five questions on one card. */
export const D1_HISTORY = [
  said("d-1", "user", "is the nightly export finished?", 50),
  note("d-n1", "Reading the export job's last run.", 49, "d-t1"),
  said("d-2", "user", "what changed in the billing job this week?", 40),
  said("d-3", "user", "set up a new export for the reports team", 20),
  said("d-f", "agent", "A few details for the new export.", 19, { delivery: "question" }),
  said("d-4", "user", "and check why the orders sync is slow", 5),
].map((m) => (m.id === "d-f" ? { ...m, desk: { item: { itemId: "form-1", question: "A few details for the new export.", questions: QUESTIONS } } } : m));

/** The threads the hub lists on those messages: none on the one with no
 *  reply, the export's working with none yet, the billing one with one. */
export const D1_THREADS = [
  { parent: "d-1", replies: 0, last_at: ago(49), authors: ["agent"], working: true },
  { parent: "d-2", replies: 1, last_at: ago(38), authors: ["agent"], working: false },
  { parent: "d-4", replies: 0, last_at: ago(4), authors: [], working: false },
];
