import { ago } from "./data";

// Main's conversation with a boss whose threads are helpers (DW-1231 D1):
// the person's asks, each with a helper in a different state, the helpers'
// answers in main replying to them, and a thread holding only notes.
// Made up, and messy on purpose: long names, long lines, no name at all.

interface Ask {
  id: string;
  text: string;
  at: number;
  helper?: Record<string, unknown>;
  answers?: { text: string; at: number }[];
  thread?: { from: "user" | "agent"; text: string; at: number; note?: boolean }[];
}

const helper = (id: string, over: Record<string, unknown>) => ({
  conversation: `c-${id}`,
  item: null,
  helps: `ask-${id}`,
  handle: null,
  anchor: id,
  title: "",
  ticket: null,
  pr: null,
  channel_state: "open",
  paused: null,
  paused_said: null,
  resumable: true,
  running: false,
  queued: false,
  sessions: [],
  replies: 0,
  last_at: null,
  needs: 0,
  done_evidence: null,
  ...over,
});

const ASKS: Ask[] = [
  {
    id: "a-done",
    text: "can you find out why the weekly digest went out twice on monday",
    at: 300,
    helper: { name: "Weekly digest sent twice", channel_state: "archived", replies: 3 },
    thread: [
      { from: "agent", text: "Reading the scheduler's log for Monday.", at: 296, note: true },
      { from: "agent", text: "Two schedulers were up after the restart at 08:58, each sent it once.", at: 290 },
      { from: "user", text: "ok, make sure only one runs", at: 287 },
      { from: "agent", text: "Done: the second one now waits for the first one's lock.", at: 281 },
    ],
    answers: [{ text: "Found it and fixed it: two schedulers ran after Monday's restart. Only one runs now, so the digest goes out once.", at: 280 }],
  },
  {
    id: "a-ended",
    text: "see whether the old billing exporter can be switched off",
    at: 240,
    helper: { name: "Old billing exporter", channel_state: "archived", replies: 1 },
    thread: [{ from: "agent", text: "Two reports still read from it; I left it on and ended here.", at: 236 }],
  },
  {
    id: "a-run",
    text: "check the larkspur PRs and merge whatever is green, rebase the rest. dont touch anything that is still being reviewed",
    at: 120,
    helper: {
      name: "Larkspur PRs",
      running: true,
      replies: 4,
      sessions: [
        { id: "s-1", name: "rebase-config-loader", state: "working" },
        { id: "s-2", name: "drop-old-flags", state: "working" },
      ],
      pr: "https://git.example.com/acme/larkspur/pull/482",
    },
    thread: [
      { from: "agent", text: "Four open. Two were green and are merged; one conflicts with main and is being rebased.", at: 110 },
      { from: "user", text: "go ahead on drop old flags, just squash it", at: 100 },
      { from: "agent", text: "It needs a rebase as well, so a second session is on it.", at: 98 },
      { from: "agent", text: "Opened a session for the rebase.", at: 97, note: true },
      { from: "agent", text: "Config loader is rebased, CI at 9 of 12 checks.", at: 9 },
    ],
    answers: [{ text: "Merged 2, rebasing 2: config loader is at 9 of 12 checks, and drop old flags is being squashed.", at: 8 }],
  },
  {
    id: "a-needs",
    text: "ship the quarry release tonight if the checks are green",
    at: 95,
    helper: { name: "Quarry deploy", needs: 1, running: true, replies: 2 },
    thread: [
      { from: "agent", text: "Checks are green. The migration locks the orders table for about 40 seconds.", at: 60 },
      { from: "agent", text: "OK to run it at 18:00, when traffic is lowest?", at: 59 },
    ],
    answers: [{ text: "The Quarry release is ready, but its migration locks the orders table for about 40 seconds. OK to run it at 18:00?", at: 58 }],
  },
  {
    id: "a-wait",
    text: "draft the release notes for 0.9 from the merged PRs",
    at: 50,
    helper: { name: "Release notes 0.9", queued: true },
  },
  {
    id: "a-stop",
    text: "rotate the staging signing key and update the two services that use it",
    at: 44,
    helper: { name: "Rotate the staging signing key", paused: "stop", paused_said: "You stopped it at 14:20. Resume lets it go on.", replies: 1 },
    thread: [{ from: "agent", text: "New key made; the first service is restarting with it.", at: 41 }],
    answers: [{ text: "Made the new key and switched the first service to it.", at: 40 }],
  },
  {
    id: "a-fail",
    text: "restore last night's backup into a scratch database and check the row counts",
    at: 36,
    helper: { name: "Backup restore drill", paused: "failing", paused_said: "Its turns failed twice: permission denied on the vault path. Resume tries again.", replies: 2 },
    thread: [
      { from: "agent", text: "Starting the restore into scratch-db-3.", at: 34 },
      { from: "agent", text: "The restore couldn't read the backup: permission denied on the vault path.", at: 33 },
    ],
  },
  {
    id: "a-long",
    text: "ask the vendor about SSO and whether the SAML metadata can be rotated without downtime, and what it costs if it can't, then tell me what they said in plain words",
    at: 28,
    helper: {
      name: "Vendor SSO and SAML metadata rotation without downtime",
      running: true,
      replies: 6,
    },
    answers: [
      {
        text: "The vendor says the SAML metadata can be rotated with no downtime if both certificates are kept side by side for a day; they'd want two weeks' notice, there is no charge, and they sent a runbook with the exact steps to follow on our side.",
        at: 6,
      },
    ],
  },
  {
    id: "a-unnamed",
    text: "tidy the sidebar groups, the empty ones especially",
    at: 20,
    helper: { name: null, running: false, replies: 1 },
    thread: [{ from: "agent", text: "Which groups count as empty: no agents, or nothing running?", at: 18 }],
  },
];

/** An ask from weeks ago, before main's loaded page: its thread is opened
 *  from the list, its first message and its helper's answer read around
 *  it. */
const EARLIER: Ask = {
  id: "a-earlier",
  text: "find every cron job that still writes to the old reports bucket",
  at: 30_000,
  helper: { name: "Cron jobs on the old reports bucket", channel_state: "archived", replies: 2 },
  thread: [
    { from: "agent", text: "Three jobs write there: nightly-usage, invoices-export and audit-trail.", at: 29_990 },
    { from: "agent", text: "Moved all three to the new bucket; the old one has had no writes since.", at: 29_000 },
  ],
  answers: [{ text: "All three cron jobs now write to the new bucket, and the old one gets nothing.", at: 28_990 }],
};

/** A plain thread on one of the person's messages, holding only working
 *  notes and a notice: it has no replies. */
const NOTES = {
  id: "a-notes",
  text: "what time is the vendor call tomorrow",
  at: 14,
  thread: [
    { from: "agent" as const, text: "Looking at the calendar.", at: 13, note: true },
    { from: "agent" as const, text: "Reading the invite's agenda.", at: 13, note: true },
  ],
};

const said = (id: string, from: string, text: string, at: number, mark?: Record<string, unknown>) => ({ id, from, text, at: ago(at), ...(mark ? { mark } : {}) });

/** Main's history: each ask, then Desk's words and the helpers' answers. */
export const CHIP_HISTORY = [
  ...[...ASKS, NOTES].flatMap((a) => [
    said(a.id, "user", a.text, a.at),
    ...(a.id === "a-run" ? [said("a-run-said", "agent", "Started a helper on it: **Larkspur PRs**. Its answers come under your message.", a.at - 1, { told: true })] : []),
    ...("answers" in a && a.answers ? a.answers.map((x, i) => said(`${a.id}-ans-${i}`, "agent", x.text, x.at, { told: true, in_reply_to: a.id })) : []),
  ]),
  said("a-quick", "user", "is the build box disk ok now", 4),
  said("a-quick-ans", "agent", "Yes: 61% free after clearing 38 GB of old build caches.", 4, { told: true }),
].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

/** The boss's children, as `/channels` lists them. */
export const CHIP_CHANNELS = [...ASKS, EARLIER].flatMap((a) => (a.helper ? [helper(a.id, { ...a.helper, last_at: a.thread?.at(-1) ? ago(a.thread.at(-1)!.at) : null })] : []));

/** The threads as `/threads` lists them: today's counts include notes; a
 *  hub with the paged listing counts replies alone, the answers in main
 *  among them. */
export const chipThreads = (repliesOnly: boolean) => [...ASKS, NOTES, EARLIER]
  .filter((a) => a.thread?.length)
  .map((a) => ({ parent: a.id, replies: repliesOnly ? a.thread!.filter((t) => !("note" in t && t.note)).length + ("answers" in a && a.answers ? a.answers.length : 0) : a.thread!.length, last_at: ago(a.thread!.at(-1)!.at), authors: [...new Set(a.thread!.map((t) => t.from))], working: !!a.helper?.running }))
  .sort((a, b) => Date.parse(b.last_at) - Date.parse(a.last_at));

/** Thread `parent`'s own messages, oldest first. */
export const chipThread = (parent: string) =>
  ([...ASKS, NOTES, EARLIER].find((a) => a.id === parent)?.thread ?? []).map((t, i) => said(`${parent}-r-${i}`, t.from, t.text, t.at, t.note ? { note: true } : undefined));

/** What main reads around its ask from weeks ago: the ask, then its
 *  helper's answer. */
export const chipAround = (id: string) =>
  id === EARLIER.id
    ? [said(EARLIER.id, "user", EARLIER.text, EARLIER.at), ...EARLIER.answers!.map((x, i) => said(`${EARLIER.id}-ans-${i}`, "agent", x.text, x.at, { told: true, in_reply_to: EARLIER.id }))]
    : null;

export const CHIP_IDS = new Set([...ASKS, NOTES, EARLIER].map((a) => a.id));
