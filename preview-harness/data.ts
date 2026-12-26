export const BOSS = "desk";
const NOW = Date.now();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

const ASKS = [
  "ok James told me that all requests to the hoplon staging box are timing out since this morning, can you look",
  "I dont understand why nobody picked up the vellev PRs, there are 4 of them sitting there green",
  "check patchwork prod is still on the new image and the scrape is fine",
  "can you get mantis to stop spamming the #ops channel with the same alert",
  "why is the desk nightly build red again",
  "the hoplon onboarding emails still have the old logo",
  "please merge the vellev fastembed bump once CI is green",
  "look at why the devbox ran out of disk overnight",
  "James wants the hoplon invoice export as CSV not PDF",
  "can we get the anelace landing page copy reviewed by friday",
  "is the patchwork worker still saying worker is full",
  "set up a reminder for the mantis contract renewal",
  "what happened with the starmoire edge deploy",
  "make the vellev memory recall faster, its slow on long histories",
  "find out who owns the old hoplon S3 bucket",
  "tidy the desk sidebar, too many sessions in it",
  "re-run the patchwork training chunk job for Allan",
  "the phone app keeps logging me out",
  "check the anelace domain renewal date",
  "ask Mat if the patchwork bump went ok",
  "draft a reply to Matt about the mantis windows install",
  "why does hoplon search return nothing for accented names",
  "vellev release notes for 0.9",
];

const shortTitle = (s: string) => (s.length > 34 ? `${s.slice(0, 33)}…` : s);

const sessions = (i: number) =>
  i === 0
    ? [{ id: "hoplon-staging-timeouts", name: "hoplon-staging-timeouts", state: "working" }]
    : i === 1
      ? [
          { id: "vellev-pr-212", name: "vellev-pr-212", state: "idle" },
          { id: "vellev-pr-214", name: "vellev-pr-214", state: "working" },
        ]
      : i === 13
        ? [{ id: "vellev-recall-perf", name: "vellev-recall-perf", state: "working" }]
        : [];

export const CHANNELS = ASKS.map((ask, i) => ({
  conversation: `c-${i}`,
  item: `i-${i}`,
  handle: `ask-${i}`,
  anchor: `row-${i}`,
  title: i % 5 === 3 ? ask : shortTitle(ask),
  ticket: i === 1 ? "DW-1214" : null,
  pr: i === 6 ? "driftwerk/vellev#219" : null,
  channel_state: i === 19 || i === 20 ? "done" : i >= 21 ? "archived" : "open",
  paused: i === 7 ? "failing" : i === 16 ? "plan" : null,
  paused_said: i === 7 ? "Its turns kept failing. Resume to try again." : i === 16 ? "Paused at your plan's limit until 18:00." : null,
  resumable: i === 7 ? true : i === 16 ? false : null,
  running: i === 0,
  queued: i === 4,
  sessions: sessions(i),
  replies: i < 3 ? 6 : 0,
  last_at: ago(5 + i * 23),
  needs: i === 2 || i === 9 ? 1 : 0,
  done_evidence: i === 19 ? "Mat said the bump went fine" : null,
  ticket_title: i === 1 ? "Vellev PRs wait for review" : null,
  opened_at: ago(20 + i * 31),
  archives_at: null,
  slack: null,
  read: null,
  unread: i % 4 === 1 ? { count: 1 + (i % 3), for_you: 0, first: null, last: { at: ago(5 + i * 23), message_id: `n-${i}` }, capped: false } : null,
}));

const notes = (channel: number, n: number) =>
  Array.from({ length: n }, (_, k) => ({
    id: `note-${channel}-${k}`,
    from: "agent",
    text: ["Checking the board.", "Read the session's last turn.", "Nothing new from the session.", "Looked at the PR checks."][k % 4],
    at: ago(300 - k * 4),
    mark: { note: true, weight: "routine", turn: `t-${channel}-${Math.floor(k / 6)}` },
  }));

export const CHANNEL_THREADS: Record<string, unknown[]> = Object.fromEntries(
  CHANNELS.map((c, i) => [`desk:thread:${c.anchor}`, i === 0 ? [...notes(i, 9), { id: "say-0", from: "agent", text: "Started a session on the staging box; it's reading the nginx logs.", at: ago(14) }] : notes(i, i % 3 === 0 ? 57 : 12 + i)]),
);

export const THREADS: unknown[] = [];

export const HISTORY = [
  { id: "h-0", from: "agent", text: "Morning. Overnight: the desk nightly went red on a flaky test, Patchwork prod is healthy.", at: ago(480) },
  ...ASKS.slice(0, 16).flatMap((ask, i) => [
    { id: `row-${i}`, from: "user", text: ask, at: ago(400 - i * 22) },
    {
      id: `ptr-${i}`,
      from: "agent",
      text: `#${CHANNELS[i]!.title} · ${["started a session on it", "looking into it", "on it", "opened a channel for this"][i % 4]}`,
      at: ago(399 - i * 22),
      mark: { pointer: { conversation: `c-${i}`, updates: 1 } },
    },
  ]),
  { id: "h-x", from: "user", text: "where are you with all of this? I can't find anything", at: ago(20) },
  { id: "h-y", from: "agent", text: "Each request has its own channel in the Work column: 16 are open. Hoplon staging has a session working; the rest are waiting on me.", at: ago(19) },
];
