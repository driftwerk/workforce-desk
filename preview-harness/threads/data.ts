// Seeded, made-up threads for the Threads view's screenshots: messy on
// purpose (long names, every mark, unread, old channels, Slack, rooms).

const NOW = Date.now();
export const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

export const AGENTS = [
  { id: "desk", name: "Desk", isDefault: true },
  { id: "kestrel", name: "Kestrel", isDefault: false },
  { id: "northwind", name: "Northwind", isDefault: false },
  { id: "bramble", name: "Bramble", isDefault: false },
];

const NAMES = [
  "Larkspur PRs",
  "Quarry deploy",
  "Duplicate alerts",
  "Invoice export",
  "Flaky checkout test",
  "Weekly digest",
  "Staging password",
  "Docs preview",
  "why is the nightly so slow",
  "Kestrel dashboard",
  "Release notes 0.9",
  "Disk alert on the build box",
  "Onboarding email copy",
  "Backup restore drill",
  "Alert thresholds",
  "Ask the vendor about SSO and whether the SAML metadata can be rotated without downtime",
  "Rotate the signing key",
  "Search returns nothing for accented names",
  "Contract renewal reminder",
  "Tidy the sidebar",
];

const SNIPPETS = [
  "Config loader is rebased, CI at 9 of 12 checks",
  "The migration locks the orders table for ~40s. OK to run it at 18:00?",
  "Found it: the retry wraps the send, so a timeout posts twice",
  "the date column came out US format again",
  "Ran it 50 times, failed 3. It is the clock in the fixture",
  "Sent. 3 PRs merged, 2 stalled, 1 waiting on the vendor",
  "Paused after two failed turns: permission denied on the vault path",
  "Preview is up, fixed two broken links on the API page",
  "Cache misses on every run since the base image moved",
  "numbers are a day behind again",
  "Draft is in the release folder, waiting on two changelog lines",
  "Cleared 38 GB of old build caches, 61% free now",
  "can we make the first line shorter, it wraps on phones",
  "Restored last night's backup into a scratch database in 11 minutes",
  "Raised the disk warning to 85% and the page to 92%",
  "Sent the questions about metadata rotation; no answer yet",
];

const MARKS = ["running", "needs", "running", null, "done", null, "stopped", "done", "done", "needs", "done", "done", null, "done", "done", null] as const;
const ORIGINS = ["main", "main", "main", "slack", "main", "main", "main", "main", "retired", "main", "main", "retired", "main", "main", "main", "slack"] as const;

/** Threads per agent, newest first: most on Desk's main conversation. */
export const threadsOf = (agent: string, n: number) => {
  const share = agent === "desk" ? Math.round(n * 0.7) : Math.round(n * 0.1);
  const offset = AGENTS.findIndex((a) => a.id === agent);
  return Array.from({ length: share }, (_, i) => {
    const k = i + offset * 7;
    const mark = MARKS[k % MARKS.length]!;
    const origin = agent === "desk" ? ORIGINS[k % ORIGINS.length]! : "dm";
    const at = ago(i * (i < 12 ? 38 : 97) + offset * 13 + 8);
    const who = k % 5 === 3 ? "user" : k % 7 === 2 ? `${NAMES[k % NAMES.length]!.split(" ")[0]} helper` : "agent";
    return {
      parent: `t-${agent}-${i}`,
      replies: agent === "desk" && i === 0 ? 4 : 1 + ((k * 7) % 23),
      last_at: at,
      authors: ["user", "agent"],
      working: mark === "running",
      name: k % 11 === 6 ? null : `${NAMES[k % NAMES.length]}${i >= NAMES.length ? ` ${Math.floor(i / NAMES.length) + 1}` : ""}`,
      snippet: { who, text: SNIPPETS[k % SNIPPETS.length]!, at },
      mark,
      helper: mark ? { conversation: `c-${agent}-${i}`, state: mark, said: mark === "stopped" ? "Its turns failed twice: permission denied" : null, sessions: mark === "running" ? [{ id: "s1" }, { id: "s2" }].slice(0, 1 + (k % 2)) : [], pr: null } : null,
      origin,
      unread: i < 9 && k % 2 === 0 ? { count: 2, for_you: 1 + (k % 3), first: null, last: { at, message_id: `r-${agent}-${i}` }, capped: false } : { count: 0, for_you: 0, first: null, last: null, capped: false },
      anchor: { who: k % 4 === 1 ? "agent" : "user", text: agent === "desk" && i === 0 ? ASKS[0]! : `${NAMES[k % NAMES.length]}: can you take this on?`, at: ago(i * 97 + 300) },
    };
  });
};

const ASKS = [
  "check the larkspur PRs and merge whatever is green, rebase the rest. dont touch anything that is still being reviewed",
  "ship the quarry release today if the checks are green",
  "can you get kestrel to stop posting the same alert twice in #ops, it did it 6 times this morning",
  "the invoice export date column is wrong again",
  "why does the checkout test keep flaking",
];

/** What an older hub's `/threads` said: no names, marks or unread. */
export const older = (t: ReturnType<typeof threadsOf>[number]) => ({ parent: t.parent, replies: t.replies, last_at: t.last_at, authors: t.authors, working: t.working });

const STEPS = ["Looking into it now.", "Found where it starts; checking one more thing.", "ok, go ahead", "Done the first part, the rest is under way."];

/** A thread's replies: as many as its row says, its newest the snippet. */
export const repliesOf = (t: ReturnType<typeof threadsOf>[number]) =>
  t.parent === "t-desk-0"
    ? FIRST(t.parent)
    : Array.from({ length: t.replies }, (_, k) => ({
        id: `${t.parent}-${k}`,
        from: k === t.replies - 1 ? (t.snippet.who === "user" ? "user" : "agent") : STEPS[k % STEPS.length] === "ok, go ahead" ? "user" : "agent",
        text: k === t.replies - 1 ? t.snippet.text : STEPS[k % STEPS.length]!,
        at: new Date(Date.parse(t.last_at) - (t.replies - 1 - k) * 7 * 60_000).toISOString(),
      }));

/** The thread open in most shots: the helper's replies to the person's ask. */
const FIRST = (parent: string) => [
  { id: `${parent}-a`, from: "agent", text: "Four open. *Retry on 429* and *Bump the parser* were green, merged both. *Split config loader* conflicts with main, a session is rebasing it. *Drop old flags* still has a review open, left alone.", at: ago(43) },
  { id: `${parent}-b`, from: "user", text: "go ahead on drop old flags, just squash it", at: ago(32) },
  { id: `${parent}-c`, from: "agent", text: "OK. It needs a rebase as well, so a second session is on it. I'll squash once CI is green.", at: ago(30) },
  { id: `${parent}-d`, from: "agent", text: "Config loader is rebased, CI at 9 of 12 checks. `test_reload_watch` flaked once and passed on retry.", at: ago(8) },
];

export const HISTORY = [
  { id: "h-1", from: "user", text: "can you get kestrel to stop posting the same alert twice in #ops, it did it 6 times this morning", at: ago(110) },
  { id: "h-2", from: "agent", text: "Started a helper on it: **Duplicate alerts**. Its answers come under your message.", at: ago(109) },
  { id: "t-desk-0", from: "user", text: ASKS[0], at: ago(51) },
  { id: "h-3", from: "user", text: "what time is the vendor call tomorrow", at: ago(22) },
  { id: "h-4", from: "agent", text: "10:30, 45 minutes. The agenda is in the calendar invite, and last week's notes are linked from it.", at: ago(22) },
  { id: "h-5", from: "agent", text: "The Quarry deploy needs your OK. The migration locks the orders table for about 40 seconds, so I'd run it at 18:00 when traffic is lowest.", at: ago(21) },
];

export const ROOMS = [
  { id: "r-releases", name: "releases" },
  { id: "r-ops", name: "field-ops" },
];

/** Room threads: their parents and newest replies. */
export const roomThreads = (n: number) =>
  Array.from({ length: Math.min(12, Math.round(n / 25)) }, (_, i) => {
    const room = ROOMS[i % 2]!;
    const at = ago(i * 140 + 25);
    const parent = { id: `rp-${i}`, roomId: room.id, threadId: null, author: i % 3 ? "you" : "dw/northwind", content: ["Ask the vendor about SSO", "Disk alert on the build box", "Who owns the old storage bucket?", "Onboarding email copy"][i % 4]!, hop: 0, createdAt: ago(i * 140 + 300), replyCount: 2 + i, lastReplyAt: at };
    const reply = { id: `rr-${i}`, roomId: room.id, threadId: parent.id, author: i % 2 ? "dw/kestrel" : "you", content: ["Sent the questions about metadata rotation", "Cleared 38 GB of old caches", "It belongs to the old analytics project", "can we make the first line shorter"][i % 4]!, hop: 0, createdAt: at };
    return { parent, reply };
  });
