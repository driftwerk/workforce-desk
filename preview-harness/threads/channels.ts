import { ago } from "./data";

// Main's conversation with a boss that still runs a work channel for each
// piece of work (DW-1231 D4): seventeen channels named after the start of
// the person's messages, most of them empty, one asking a question, one at
// work, one stopped, one whose turns kept failing, done and archived ones,
// and main's pointer lines to them. Made up, and messy on purpose.

interface Old {
  id: string;
  text: string;
  at: number;
  state?: "open" | "done" | "archived";
  needs?: number;
  running?: boolean;
  paused?: string;
  pausedSaid?: string;
  unread?: number;
  thread?: { from: "user" | "agent"; text: string; at: number; note?: boolean }[];
  /** What main's line says of it once the hub folded its updates. */
  folded?: string;
}

const OLD: Old[] = [
  {
    id: "o-spam",
    text: "can you get kestrel to stop spamming the #ops channel with the same alert every five minutes, it's driving everyone mad",
    at: 260,
    needs: 1,
    unread: 2,
    thread: [
      { from: "agent", text: "Kestrel's alert rule fires on every check, not on change.", at: 250 },
      { from: "agent", text: "Should it post once per incident, or once an hour while it lasts?", at: 248 },
    ],
  },
  {
    id: "o-larkspur",
    text: "check the larkspur PRs",
    at: 220,
    running: true,
    unread: 1,
    thread: [
      { from: "agent", text: "Reading the open PRs.", at: 219, note: true },
      { from: "agent", text: "Two are green and merged, one is rebasing.", at: 12 },
    ],
  },
  { id: "o-digest", text: "why did the weekly digest go out twice", at: 210 },
  {
    id: "o-key",
    text: "rotate the staging signing key",
    at: 200,
    paused: "stop",
    pausedSaid: "You stopped it at 14:20. Resume lets it go on.",
    thread: [{ from: "agent", text: "New key made; the first service is restarting with it.", at: 190 }],
  },
  {
    id: "o-restore",
    text: "restore last night's backup into a scratch database and check the row counts match production within a percent",
    at: 180,
    paused: "failing",
    pausedSaid: "Its turns failed twice: permission denied on the vault path. Resume tries again.",
    thread: [{ from: "agent", text: "The restore couldn't read the backup: permission denied on the vault path.", at: 170 }],
  },
  { id: "o-sidebar", text: "tidy the sidebar groups", at: 160 },
  { id: "o-vendor", text: "ask the vendor about SSO", at: 150 },
  { id: "o-quarry", text: "ship quarry tonight if green", at: 140 },
  {
    id: "o-bucket",
    text: "which cron jobs still write to the old reports bucket",
    at: 130,
    folded:
      "3 updates · last: found four cron jobs still writing to the old reports bucket: the nightly export, the weekly digest, the invoice archiver and a forgotten test job on the staging box that nobody has owned since the spring move",
  },
  { id: "o-fonts", text: "the fonts look blurry on the windows build", at: 120 },
  { id: "o-invoices", text: "chase the two unpaid invoices from october", at: 110 },
  { id: "o-ci", text: "CI is slow again", at: 100 },
  { id: "o-onboard", text: "write the onboarding doc for new contractors", at: 90 },
  {
    id: "o-release",
    text: "draft the 0.9 release notes",
    at: 2900,
    state: "done",
    thread: [{ from: "agent", text: "Drafted from the 31 merged PRs and posted to the release page.", at: 2880 }],
  },
  { id: "o-flags", text: "drop the old feature flags", at: 3100, state: "done" },
  {
    id: "o-audit",
    text: "audit who can still reach the old billing database",
    at: 12_000,
    state: "archived",
    thread: [
      { from: "agent", text: "Four service accounts and two people.", at: 11_990 },
      { from: "user", text: "remove the people, keep the accounts for now", at: 11_980 },
      { from: "agent", text: "Done: both people's access is removed.", at: 11_970 },
    ],
  },
  { id: "o-dns", text: "move the docs site DNS to the new provider", at: 14_000, state: "archived" },
];

const said = (id: string, from: string, text: string, at: number, mark?: Record<string, unknown>) => ({ id, from, text, at: ago(at), ...(mark ? { mark } : {}) });

const lastOf = (o: Old): number => o.thread?.at(-1)?.at ?? o.at;

/** The boss's children, as `/channels` lists them: `archived` ones only
 *  when asked. */
export const oldChannels = (archived: boolean) =>
  OLD.filter((o) => archived || o.state !== "archived").map((o) => ({
    conversation: `c-${o.id}`,
    item: `i-${o.id}`,
    helps: null,
    handle: `w-${o.id}`,
    anchor: `p-${o.id}`,
    title: o.text,
    ticket: null,
    pr: null,
    channel_state: o.state ?? "open",
    paused: o.paused ?? null,
    paused_said: o.pausedSaid ?? null,
    resumable: !!o.paused,
    running: !!o.running,
    queued: false,
    sessions: o.running ? [{ id: "s-9", name: "larkspur-rebase", state: "working" }] : [],
    replies: (o.thread ?? []).filter((t) => !t.note).length,
    last_at: o.thread ? ago(lastOf(o)) : null,
    needs: o.needs ?? 0,
    done_evidence: null,
    opened_at: ago(o.at),
    unread: { count: o.unread ?? 0, for_you: o.unread ?? 0, first: null, last: null, capped: false },
  }));

/** The boss's channels as a hub that retired them lists them when asked
 *  (`retired=1`): each its work main's again, archived, saying when, with
 *  what's unread in it. */
export const retiredChannels = () =>
  oldChannels(true).map((c) => ({
    ...c,
    item: null,
    handle: null,
    channel_state: "archived",
    paused: null,
    paused_said: null,
    resumable: null,
    running: false,
    sessions: [],
    needs: 0,
    retired_at: ago(60),
  }));

/** `text` as the hub names a channel after it: whole, or cut at the last
 *  word that fits in 60 characters. */
const cut = (text: string): string => (text.length <= 60 ? text : text.slice(0, text.lastIndexOf(" ", 60)));

/** Main's history: each of the person's messages, then the boss's pointer
 *  line to the channel it opened for it. */
export const OLD_HISTORY = OLD.flatMap((o) => [
  said(`m-${o.id}`, "user", o.text, o.at),
  said(`p-${o.id}`, "agent", `#${cut(o.text)} · ${o.needs ? "asks you something" : (o.folded ?? "started a session on it")}`, o.at - 1, { pointer: { conversation: `c-${o.id}`, updates: 1 } }),
]).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

/** The threads as today's `/threads` lists them: those with a message,
 *  counting notes, at work where its hub still `runs` the channels. */
export const oldThreads = (runs: boolean) =>
  OLD.filter((o) => o.thread?.length)
    .map((o) => ({ parent: `p-${o.id}`, replies: o.thread!.length, last_at: ago(lastOf(o)), authors: [...new Set(o.thread!.map((t) => t.from))], working: runs && !!o.running }))
    .sort((a, b) => Date.parse(b.last_at) - Date.parse(a.last_at));

/** Thread `parent`'s own messages, oldest first. */
export const oldThread = (parent: string) =>
  (OLD.find((o) => `p-${o.id}` === parent)?.thread ?? []).map((t, i) => said(`${parent}-r-${i}`, t.from, t.text, t.at, t.note ? { note: true } : undefined));

export const OLD_IDS = new Set(OLD.map((o) => `p-${o.id}`));

/** The Needs you list: the channel's question its session put, given the
 *  person, beside an approval and a follow-up. */
export const OLD_NEEDS = [
  {
    id: "n-1",
    boss: "boss",
    kind: "decision",
    state: "open",
    blocking: true,
    title: "Kestrel's #ops alert: once per incident, or hourly?",
    what: "Kestrel's alert rule fires on every check. Should it post once per incident, or once an hour while it lasts?",
    source: "kestrel-alerts session",
    since: ago(248),
    choices: [
      { label: "Once per incident", suggested: true },
      { label: "Hourly while it lasts", suggested: false },
    ],
    forYou: false,
    undo: false,
    anchor: "p-o-spam",
    channel: "can you get kestrel to stop spamming the #ops channel",
  },
  {
    id: "n-2",
    boss: "boss",
    kind: "approval",
    state: "open",
    blocking: false,
    title: "Run the orders migration at 18:00",
    what: "The Quarry release's migration locks the orders table for about 40 seconds.",
    since: ago(58),
    choices: [
      { label: "Run it at 18:00", suggested: true },
      { label: "Not tonight", suggested: false },
    ],
    forYou: false,
    undo: false,
    channel: "ship quarry tonight if green",
  },
  {
    id: "n-3",
    boss: "boss",
    kind: "followup",
    state: "open",
    blocking: false,
    title: "Reply to the vendor about SSO",
    what: "They asked for two weeks' notice before the SAML metadata is rotated.",
    since: ago(30),
    choices: [],
    forYou: true,
    undo: false,
    channel: "ask the vendor about SSO",
  },
];
