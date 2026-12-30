// Seeded, made-up threads for the Threads view's screenshots: messy on
// purpose (long names, every mark, unread, old channels, Slack, rooms, and
// starts that are working notes, "#ok" openings, quotes, markdown, long
// lines, or not there at all).

const NOW = Date.now();
export const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

export const AGENTS = [
  { id: "desk", name: "Desk", isDefault: true },
  { id: "kestrel", name: "Kestrel", isDefault: false },
  { id: "northwind", name: "Northwind", isDefault: false },
  { id: "bramble", name: "Bramble", isDefault: false },
  { id: "wren", name: "Wren", isDefault: false },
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
const ORIGINS = ["main", "main", "main", "slack", "main", "main", "main", "main", "slack", "main", "main", "dm", "main", "main", "main", "slack"] as const;

/** Threads per agent, newest first: most on Desk's main conversation. */
export const threadsOf = (agent: string, n: number) => {
  const share = agent === "wren" ? 0 : agent === "desk" ? Math.round(n * 0.7) : Math.round(n * 0.1);
  const offset = AGENTS.findIndex((a) => a.id === agent);
  return Array.from({ length: share }, (_, i) => {
    const k = i + offset * 7;
    const mark = MARKS[k % MARKS.length]!;
    const origin = agent === "desk" ? ORIGINS[k % ORIGINS.length]! : "dm";
    const at = ago(i * (i < 12 ? 38 : 97) + offset * 13 + 8);
    const who = k % 5 === 3 ? "user" : k % 7 === 2 ? `${NAMES[k % NAMES.length]!.split(" ")[0]} helper` : "agent";
    return {
      parent: `t-${agent}-${i}`,
      replies: agent === "desk" && i === 0 ? 4 : `t-${agent}-${i}` === LONG.parent ? LONG.replies : 1 + ((k * 7) % 23),
      last_at: at,
      authors: ["user", "agent"],
      working: mark === "running",
      name: k % 11 === 6 ? null : `${NAMES[k % NAMES.length]}${i >= NAMES.length ? ` ${Math.floor(i / NAMES.length) + 1}` : ""}`,
      snippet: { who, text: SNIPPETS[k % SNIPPETS.length]!, at },
      mark,
      helper: mark ? { conversation: `c-${agent}-${i}`, state: mark, said: mark === "stopped" ? "Its turns failed twice: permission denied" : null, sessions: mark === "running" ? [{ id: "s1" }, { id: "s2" }].slice(0, 1 + (k % 2)) : [], pr: null } : null,
      origin,
      unread: i < 9 && k % 2 === 0 ? { count: 2, for_you: 1 + (k % 3), first: null, last: { at, message_id: `r-${agent}-${i}` }, capped: false } : { count: 0, for_you: 0, first: null, last: null, capped: false },
      anchor: { who: k % 4 === 1 || STARTS[k % STARTS.length]!.note ? "agent" : "user", text: agent === "desk" && i === 0 ? ASKS[0]! : STARTS[k % STARTS.length]!.text, note: agent !== "desk" || i ? !!STARTS[k % STARTS.length]!.note : false, at: ago(i * 97 + 300) },
      /** Its start is nowhere its hub can find it. */
      lost: i > 0 && k % 9 === 4,
    };
  });
};

/** How threads start, as messy as they come. */
const STARTS: readonly { text: string; note?: boolean }[] = [
  { text: "Working note, 26 Dec 14:02 — checked the build box disk again", note: true },
  { text: "#ok I looked at the flaky checkout test and it is the clock in the fixture" },
  { text: "hey can you look at why the nightly is so slow since the base image moved, it has been like this all week and nobody has had a look at it yet" },
  { text: "> the date column came out US format again\nfix the invoice export date column before Friday's run" },
  { text: "**Quarry deploy**: the migration locks the orders table for about 40 seconds, run it at 18:00?" },
  { text: "ok so rotate the signing key tonight?" },
  { text: "Status update 09:30 about the weekly digest: 3 PRs merged, 2 stalled" },
  { text: "please ask the vendor whether the SSO metadata can be rotated without downtime and what their rate limit is on the metadata endpoint, and put the answer in the contract folder" },
  { text: "Working note — retried the restore drill, 11 minutes", note: true },
  { text: "alert thresholds: raise disk warning to 85%" },
];

const ASKS = [
  "check the larkspur PRs and merge whatever is green, rebase the rest. dont touch anything that is still being reviewed",
  "ship the quarry release today if the checks are green",
  "can you get kestrel to stop posting the same alert twice in #ops, it did it 6 times this morning",
  "the invoice export date column is wrong again",
  "why does the checkout test keep flaking",
];

/** The short summary a hub that sums threads up writes of each start the
 *  person made, by its words. */
const SUMMARIES: ReadonlyMap<string, string> = new Map([
  [STARTS[1]!.text, "Checkout test clock fix"],
  [STARTS[2]!.text, "Slow nightly since base image move"],
  [STARTS[3]!.text, "Invoice export date format"],
  [STARTS[4]!.text, "Quarry migration timing"],
  [STARTS[5]!.text, "Rotate the signing key"],
  [STARTS[6]!.text, "Weekly digest status"],
  [STARTS[7]!.text, "Vendor SSO metadata rotation"],
  [STARTS[9]!.text, "Disk alert thresholds"],
  [ASKS[0]!, "Merge green Larkspur PRs"],
]);

/** Thread `t` as a hub that sums threads up lists it: its summary and the
 *  person's whole first line, but for every third, not summed up yet. */
export const summed = <T extends { anchor: { text: string; note: boolean } }>(t: T, i: number): T => {
  const summary = SUMMARIES.get(t.anchor.text);
  return summary && i % 3 !== 2 ? { ...t, summary, line: t.anchor.text.split("\n").at(-1) } : t;
};

/** What an older hub's `/threads` said: no names, marks or unread. */
export const older = (t: ReturnType<typeof threadsOf>[number]) => ({ parent: t.parent, replies: t.replies, last_at: t.last_at, authors: t.authors, working: t.working });

const STEPS = ["Looking into it now.", "Found where it starts; checking one more thing.", "ok, go ahead", "Done the first part, the rest is under way."];

/** A thread's replies: as many as its row says, its newest the snippet. */
export const repliesOf = (t: ReturnType<typeof threadsOf>[number]) =>
  t.parent === "t-desk-0"
    ? FIRST(t.parent)
    : Array.from({ length: t.replies }, (_, k) => ({
        id: `${t.parent}-${k}`,
        from: k === t.replies - 1 || k === 0 ? (t.snippet.who === "user" ? "user" : "agent") : STEPS[k % STEPS.length] === "ok, go ahead" ? "user" : "agent",
        text: k === t.replies - 1 || k === 0 ? t.snippet.text : STEPS[k % STEPS.length]!,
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

/** An ordinary agent's chat: the messages its newest threads are on, each
 *  with the agent's answer in the chat, oldest first. */
export const historyOf = (agent: string) =>
  threadsOf(agent, 300)
    .slice(0, 4)
    .reverse()
    .flatMap((t, i) => [
      { id: t.parent, from: t.anchor.who === "user" ? "user" : "agent", text: t.anchor.text, at: ago(240 - i * 50) },
      { id: `${t.parent}-said`, from: t.anchor.who === "user" ? "agent" : "user", text: SNIPPETS[(i * 5) % SNIPPETS.length]!, at: ago(238 - i * 50) },
    ]);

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

type Listed = ReturnType<typeof threadsOf>[number];

const SAID = [
  "The alert API has its own rate limit, so when it answers 429 the retry fires again and the same alert posts twice. I've put the retry behind the rate limit and kept one send per alert.",
  "rate limit on the export API is 60 a minute, the nightly job sends 400 in a burst",
  "Raised the rate limit for the build box's webhook; it was dropping deploy events during the release window and nobody noticed for two days because the dashboard only counts successes, not the 429s, which is why this took so long to find and why the counts in last week's digest were off by roughly a third.",
  "no rate limit errors since the fix. Closing this.",
  "Can we ask the vendor whether the SSO metadata endpoint has a rate limit?",
];

const BETWEEN = ["Looking at it now.", "ok, go ahead", "Done, the checks are green.", "Can you say which one?"];

/** The thread the long-thread shots open: far down the list, with a match
 *  only in its `at`th reply from the newest, pages back with a page more
 *  above it. */
export const LONG = { parent: "t-desk-180", replies: 460, at: 300, said: "The quokka migration needs the old export kept for a week." };

/** The replies of the `i`th thread of its agent as the search shots tell
 *  them, newest first, as many as the list says, so a match opened is found
 *  in its thread. */
export const saidIn = (t: Listed, i: number) => {
  const n = t.parent === LONG.parent ? LONG.replies : t.replies;
  return Array.from({ length: n }, (_, k) => ({
    id: `${t.parent}-${k}`,
    text: t.parent === LONG.parent ? (k === LONG.at ? LONG.said : BETWEEN[k % BETWEEN.length]!) : k % 2 ? BETWEEN[k % BETWEEN.length]! : SAID[(i + k / 2) % SAID.length]!,
    at: new Date(Date.parse(t.last_at) - k * 11 * 60_000).toISOString(),
    you: (i + k) % 3 === 1,
  }));
};

const fits = (text: string, words: string[]) => words.every((w) => text.toLowerCase().includes(w));
const marked = (text: string, words: string[]) => {
  const at = text.toLowerCase().indexOf(words[0]!);
  const start = Math.max(0, at - 60);
  return `${start ? "…" : ""}${text.slice(start, start + 220)}${start + 220 < text.length ? "…" : ""}`;
};

/** `/api/desk/threads/search` on a new hub: threads whose replies hold the
 *  words, best first, several matches each, paged. */
export const searchThreads = (lists: Record<string, Listed[]>, p: URLSearchParams) => {
  const words = (p.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean).map((w) => w.replace(/(ing|ed|s)$/, ""));
  const limit = Number(p.get("limit") ?? 50);
  const from = p.get("from");
  const found = Object.entries(lists).flatMap(([agent, ts]) =>
    ts.flatMap((t, i) => {
      if (i >= 60 && t.parent !== LONG.parent) return [];
      if (p.get("in") && p.get("in") !== t.parent) return [];
      if (p.get("finished") === "false" && t.mark === "done") return [];
      const replies = saidIn(t, i).slice(0, 12).concat(t.parent === LONG.parent ? saidIn(t, i).slice(LONG.at, LONG.at + 1) : []);
      const matches = replies
        .filter((r) => fits(r.text, words) && (!from || (from === "you") === r.you))
        .map((r) => ({ id: r.id, who: r.you ? { kind: "you", id: "you", name: "You" } : { kind: "agent", id: agent, name: AGENTS.find((a) => a.id === agent)!.name }, at: r.at, kind: "reply", excerpt: marked(r.text, words) }));
      if (fits(t.anchor.text, words)) matches.push({ id: t.parent, who: { kind: "you", id: "you", name: "You" }, at: t.anchor.at, kind: "anchor", excerpt: marked(t.anchor.text, words) });
      return matches.length ? [{ agent, parent: t.parent, name: t.name, rank: 1 / (1 + i) + matches.length * 0.05, matches: matches.slice(0, 5) }] : [];
    }),
  );
  const sorted = found.sort((a, b) => b.rank - a.rank);
  const start = Number(p.get("cursor") ?? 0);
  const page = sorted.slice(start, start + limit);
  return { threads: page, more: start + limit < sorted.length, ...(start + limit < sorted.length ? { next: String(start + limit) } : {}) };
};

/** An older hub's DM search: the main chain's own messages, newest first,
 *  `page` at a time before `before`. */
export const searchDms = (agent: string, q: string, before: string | null, page = 50) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const said = agent === "desk" ? [...HISTORY, ...Array.from({ length: 4 }, (_, n) => SAID.map((text, i) => ({ id: `dm-${n}-${i}`, from: i % 2 ? "user" : "agent", text, at: ago((n * SAID.length + i) * 300 + 60) }))).flat()] : [];
  const found = said.filter((m) => fits(m.text ?? "", words)).sort((a, b) => Date.parse(b.at!) - Date.parse(a.at!));
  const from = before ? found.findIndex((m) => m.id === before) + 1 : 0;
  const shown = found.slice(from, from + page);
  return { matches: shown.map((m) => ({ id: m.id, from: m.from, at: m.at, excerpt: marked(m.text!, words) })), more: from + page < found.length };
};
