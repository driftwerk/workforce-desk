# Threads view: one conversation, every thread in one searchable list, and Desk stops opening channels

Part of Desk's front-door work. This design **replaces the section of the front-door design** that said "keep channels and make each one explain itself", and it replaces this PR's own first draft (a live Work board, in a column or a strip). It builds on the open hub PR for helpers (`crew.helper`, called "the helpers PR" below), and its hub PRs land after that one.

## In plain words

**What the person said, in short.**
- First: there is no visible logic to when a channel is made, nearly all of them are empty, the list is too long to scan for one to talk in, so they talk to Desk in main instead, and channels as a concept don't work for them.
- Then, on seeing the Work board mockups: none of it looked useful. What they want instead is a threads view like Slack's: searchable, one place that tracks threads, with search.
- Then: it should open and close as needed. Closed, it folds to a bar with a Threads icon, like the items in Slack's left-hand bar.

**Why the channels feel random, and why they are empty.** §1 has the evidence. In short: the hub opens a channel whenever a session happens to start for one of the person's messages, names it after the start of that message, never closes it, and shows only that side conversation's routine notes.

**After this change.**
- **One conversation.** The person talks to Desk in main. Quick questions are answered there.
- **Longer work answers in a thread under the person's message.** Desk starts a helper (the helpers PR) and says so in a line. The helper's progress, its answer and the person's follow-ups live in that thread, Slack-style. Its answer also shows in main as a reply to the message.
- **Desk no longer opens channels by itself.** Today's channels are retired without losing anything: their history becomes threads in the Threads view, open work goes back to main, and anything said to them later reaches main.
- **The Threads view** is the one place to find any thread:
  - every thread in one list, newest activity first, one line per row, grouped by day, unread rows in bold;
  - tabs and filters (All, Needs you, Running, Mine, Finished; where; unread only; sort);
  - search over the **text of every message and reply inside threads**, finished and old ones included;
  - the selected thread opens beside the list, in full, with its own search, Stop, a close button and a reply box;
  - a **Close** control folds the whole view to a **Threads** row in Desk's sidebar (under Needs you, with an icon), and main takes the freed space. Clicking that row opens the view again.
- **No separate board.** Whether a thread needs the person or is still running is a small mark on its row, and a tab. *(Desk's suggestion, not the person's words.)*

## Brief

The design brief, verbatim:

> Please design a full solution correctly and ensure you don't miss anything or cause any bugs and you handle any edge cases. / Please design a robust, elegant, production quality engineering solution that employs idiomatic code using a functional programming style and follows the existing codebase tech patterns. / Please make sure to design the most elegant and best solution possible from both a code and an architectural perspective / Please ensure you specify that there should be no todos or partial implementations and make sure to design appropriate tests. / Please ensure the design specifies to not write any comments that are not absolutely needed and to not create excess code duplication.

**Rules for every PR:**
- No TODOs and no partial implementations.
- No comment that isn't absolutely needed, and no duplicated code.
- Pure functions, with IO at the edges, in each codebase's own patterns: Rust in the hub, React/TypeScript with zustand in Desk and the phone.
- Nothing is kept in one hub process's memory that two replicas would disagree on.
- Migrations are additive only.
- Every behaviour has a test (§7).
- Every Desk UI PR carries rendered screenshots, Night and Day, with messy seeded data, taken with `preview-harness/` before it is merged.

**Nothing is built until the person has seen the mockups (§5).**

---

## 1. What's broken, with evidence (kept from the first draft)

`H` is the hub, workforce `origin/main` 9ab036d. `A` is Desk, workforce-desk `origin/main` ac0da2cb.

**About the screenshots.** The "before" screenshots are Desk's real components (Sidebar, Rooms, WorkChannels, ChannelPane), rendered against a fake hub fed with seeded data that copies the shape of the screenshots the person shared. The channel titles, pointer wording and "57 notes" are seeded, not captured from a real hub.
- `preview-harness/shots/before/main-night.png`, `main-day.png`: the Work column of 17+ channels named after the person's messages, nearly all "nothing running", beside main's `#… · started a session on it` pointer lines.
- `channel-empty-night.png`, `channel-empty-day.png`: an open channel. The header says "57 REPLIES" over nothing but working notes (folded as "57 working notes · Show them" once the notes setting is read), and the composer reads "Message #can you get kestrel to stop spamming the #ops channel with the same alert".
- `channel-paused-night.png`: a channel paused for failing turns.
- `list-bottom-night.png`: the bottom of the list, with Done and Archived open.

### 1.1 When a channel is made: an unstated rule, triggered by sessions

| What happens | Evidence |
|---|---|
| Every message from the person to main becomes an `Ask` item, titled with its first line (clipped to 200 characters) | H boss/work/asks.rs:78-90; work.rs:62, 316-322 |
| After every kept main turn, `carry_on` calls `spread` | H runner.rs:738-740, 915-918; hands.rs:656-666 |
| `spread` opens a channel for each top-level item that no one holds, never had a child, and has a session anywhere under it | H channels.rs:314-343 |
| The anchor row is `#‹first line›`, and the listing's title is that same raw text | H channels.rs:296; state/channels.rs:266 |
| Main's prompt says nothing about channels or `spread` | H prompt.rs:9-14, 56-101 |
| The `crew.channel` description still points at a "Channels block" that no longer exists (the board replaced it) | H tool.rs:30, 446; board.rs:2-4 |

### 1.2 Why so many stay: nothing closes them

| What happens | Evidence |
|---|---|
| A channel becomes done only when its item is closed (`settle`), by `crew.channel close`, or by Desk's POST `/state` | H channels.rs:615-643; tool.rs:287-327; state/channels.rs:414-453 |
| Asks are closed only by the boss | H asks.rs:6-9 |
| A session ending only sends main a notice. It closes no item and no channel | H digest.rs:415-421, 435 |
| Done channels are archived 7 days later, or at once if their ticket is closed | H channels.rs:62-70; postgres.rs:804-815 |
| A row says "nothing running" whenever no turn is running in it | A src/rooms/workList.ts:107-120; H state/channels.rs:289 |
| The person's own threads (no item) are never closed by anything, are left off the boss's board, and count toward the cap of 30 open children. At 30, new threads and channels are refused as FULL | H channels.rs:73-91, 622-629; board.rs:200; person.rs:320-321 |

### 1.3 Why each one is empty

| What happens | Evidence |
|---|---|
| A channel's body is only its child's thread. The brief is a `Handed` notice in the child's inbox, not a row | A src/rooms/ChannelPane.tsx:202; H channels.rs:299-304, 435-459 |
| Turn digests are stored structured (`turn_digests`), but reach Desk only as notice text, with no card field | H migrations_boss/V021; dm.rs:122-134 |
| Routine notes fold into "N working notes". The thread header counts every row, notes included (`Math.max(summary.replies, replies.length)`), so it says "57 REPLIES" over nothing. The hub's `replies` counts notice rows too | A src/rooms/DmThread.tsx:438-452; src/rooms/BossConversation.tsx:115-121; H state/channels.rs:240-248; shot `channel-empty-*` |
| The header shows the title (the person's half-sentence), a state chip, and facts only when present | A ChannelPane.tsx:53-79, 118-167 |

### 1.4 Two places for the same work, and a list too long to scan

| What happens | Evidence |
|---|---|
| The Work column lists every open channel: needs you, working, done folded, archived on demand. Nothing limits its length | A src/rooms/WorkChannels.tsx:175-224; workList.ts:39-47 |
| The board's own Work list also sits above main, folded ("Desk's work here") | A src/rooms/BossConversation.tsx:70-80; src/floor/BossWork.tsx:177 |
| Opening a channel replaces main, so the person leaves the conversation to read the work | A WorkChannels.tsx:417 |
| The narrow window, a grid's pane, ⌘K, ⌥↑/⌥↓ and voice all have their own channel paths | A WorkChannels.tsx:332-363, 284-328, 43-50, 403-404; src/voice/channels.ts:15-18 |

### 1.5 States that leak

| What happens | Evidence |
|---|---|
| Archived and done children are not read-only: the person's words still reach them and run turns | H person.rs:308-314; runner.rs:591 |
| Desk's POST `/state` skips the hand-back that `close` and `settle` do. It can also mark the Watch done for good, and `switched` won't recreate it | H state/channels.rs:430 vs tool.rs:314-319; switch.rs:44-49; postgres.rs:711-741 |
| Reopening skips the cap of 30 | H channels.rs:282-292; state/channels.rs:384 |
| `desk_shows_channels` is set on connect and never cleared | H channels.rs:38-44; gateway.rs:2831-2839 |
| Read and unread come only from Desk reads on the thread channel. Unread counts include notice rows | H state/channels.rs:224-248 |

### 1.6 Who else relies on channels

| Who | Today | After |
|---|---|---|
| Group/team conversations | Excluded: `kept()` needs the main family, the tool refuses groups, and the features are dropped for groups | H channels.rs:48-55; tool.rs:93-98; gateway.rs:1945-1953. Unaffected. |
| Other people's personal Desks, on every hub | Channels are on by default for every person's main conversation (H oversight.rs:56-58). Usage wasn't measured: production data is out of bounds | The same migration and the same new behaviour. Nothing they did in a channel is lost: replying in its thread does the same job, from main. |
| Slack | A channel can have its own Slack DM thread ("This thread is the channel for this work…") | H slack.rs:363-390. After: that thread gets one closing line pointing to main, and replies in it reach main (§4.4). |
| Phone | Shows no channels or threads. The allow-list refuses `/channels` and `/threads` | mobile/core/src/asks.rs:25-46, 163. It reads only `channel=desk` (mobile/src/chat.ts:250-252). Helper answers already arrive there as rows (`told_at`, helpers.rs on the helpers branch), but without context. After: §4.6. |
| Sessions | Never call `crew.channel`, which is in the boss's tools only | H boss/tools.rs:32-51. Unaffected. |
| The Watch (internal child for sessions no channel holds) | Listed as a hidden thread row | Kept. It still hears unheld sessions. It is not a board row. |

### 1.7 Helpers next to channels

Helpers already deliver most of what channels promised, in the right place:
- A helper is a child with `role='helper'` whose item is the ask.
- Its anchor is the person's own message.
- Its answers are posted to main's DM as replies to that message (`told_at`).
- It is archived as soon as its ask closes (`end_helper`), and its open work is handed back to main.
- On that branch, asks no longer get channels. Goals and tasks still do (`spread` at channels.rs:338), and plain threads still never close.

So keeping channels beside helpers would mean two ways to do the same thing. The rest of this design removes channels and lets helpers, threads and the board do their job.


---

## 2. The redesign

### 2.1 What each part is for

| Part | Job | Made from |
|---|---|---|
| **Main** | The one place the person talks to Desk and reads its answers | The DM, as today |
| **Thread** under a message | Everything about that one request: the helper's progress, its answer, and the person's follow-ups | DM threads (exist), the helper child (the helpers PR) |
| **Threads view** | Find any thread: list, filter, search, read and reply, beside main. Opens and closes | DM threads, room threads, retired channels; a new listing and search on the hub (§3.2, §3.3) |
| **Needs you** | The things only the person can settle | The front-door design's Needs you, unchanged. The Threads view's "Needs you" mark comes from the same items |

The Work board, and the column-or-strip (A/B) choice of this PR's first draft, are **dropped**. Nothing in §3 or §4 depends on them.

### 2.2 Threads are helpers

Kept from the first draft.

- **A reply in any thread of main goes to that row's helper.**
  - If the row has no helper, the hub starts one through `ensure_helper`, which already adopts a thread on that row. Its brief is the thread so far.
  - Plain threads (children with no item) are no longer made, so nothing is left open forever or fills the cap.
- **A reply in a finished thread** (helper ended) starts that helper again with the reply as its brief: `start` reopens it, as the helpers PR does. The person never talks into a dead room.
- **A piece of work's name** is a short plain-words name, kept apart from the person's words.
  - `work_items` gains an additive `name text` column. The title, which holds the person's words (`words_of` falls back to it), is never overwritten, so a brief always quotes what the person really wrote.
  - `crew.helper start` takes a required `name` (≤ 60 characters).
  - `crew.start` takes `name` too, and requires it when the item it starts a session for is an ask with no name yet. Without one, it refuses with "name this piece of work in a few words (name)".
  - `crew.work` can set or change `name`.
  - The Threads view and the thread header show `name`, falling back to the title clipped to 48 characters, which is only reachable for items made before this change (§3.5).
- **Where answers show.**
  - A helper's progress, and the person's follow-ups, live in the thread.
  - Its answer is posted as today (`told_at`): a row in main, `in_reply_to` the person's message. Main draws that row with a one-line quote of the message it answers ("↳ answering “check quarry prod…”"), so answers are never hidden in a fold, and the phone sees them.
  - The thread also draws main's rows whose `in_reply_to` is its anchor, in time order among its own rows, so the thread holds the whole exchange.
  - A thread's reply count is those answer rows plus the person's and Desk's words in the thread. Notes and notices never count.
- **The chip under the message in main** shows the helper's state (working, needs you, answered, stopped), its latest line to the person (≤ 120 characters), its sessions and PR, and the reply count. Clicking it opens the Threads view on that thread.
- **When a helper ends, it gives its work back** (`end` in the helpers PR): sessions still running are handed to main and heard by the Watch.

### 2.3 The Threads view

**Open** (mockup A1):
- A panel between Desk's sidebar and main, where the Work column is today. At 1440 px with the sidebar at its narrowest (220-232 px, `SIDE_MIN` in `src/shell/sideWidth.ts`): list 440 px, open thread 400 px, main the rest (about 370 px). Below 1360 px of stage, the open thread takes main's place until it is closed (§2.3, Narrow).
- **Header:** "Threads" and a **Close** button (an icon and the word, `aria-label="Close Threads"`), then the **search field** for threads and replies (§2.5). Desk has no window-wide top bar, so search lives at the top of the view rather than across the window as in Slack.
- **Tabs:** All · Needs you · Running · Mine · Finished, each with its count. *(The Needs you, Running and Mine tabs are Desk's suggestion, not the person's words.)* "Mine" is threads anchored on the person's own messages.
- **Filters under the tabs:** a where select (Everywhere, Main, other agents, rooms, Slack, old channels), an **Unread** toggle, and a sort menu (Newest activity, Oldest, Most replies).
- **The list:** one line per thread: an unread dot, a small type icon that says where it lives (main, another agent's DM, a room, Slack, an old channel; its label is the icon's accessible name and tooltip), who spoke last, the thread's name and the start of its latest reply, its mark (§2.4), and the time. Rows are grouped by day (Today, Yesterday, then dates). Unread rows are bold. The selected row is highlighted. Newest activity first. The list pages in 50 at a time as it scrolls.
- **The open thread**, beside the list: its name, its state line (running, helper since, sessions, replies), a search button that searches inside this thread with "2 of 4 ↑ ↓", Stop and Resume when it has a helper, a close button (closes the thread, not the view), then the anchor message, the replies, and a **reply box**. A reply goes to the row's helper (§2.2).

**Closed** (mockup A2):
- **Close** folds the view to a **Threads** row (an icon and the word) in Desk's sidebar, under Needs you, like Activity in Slack's left-hand bar. Main takes the freed width.
- Clicking the row opens the view again; clicking it while open closes it.
- *Desk's suggestion, not the person's words:*
  - the Threads row carries an **unread count**, the same number as the Unread tab;
  - Desk **remembers** whether the view was left open or closed, across restarts (`deskState` key `threads.open`, which is already mirrored to the hub's `/api/desk/state`);
  - reopening lands on the **thread the person was last in** (`threads.last`, the anchor and hub), falling back to the list when that thread no longer exists.
- **Alternative, mockup A2b (closer to the person's own words, "collapses to a bar with an icon that says Threads like the Slack one"):** Close folds the view to a **slim bar of its own**, about 64 px, between Desk's sidebar and main, holding a Threads icon with the word under it and the unread count. Clicking the icon, or » at the foot of the bar, opens the view again. Main takes the rest of the width, and the sidebar loses its Threads row. *(Desk's suggestion, not the person's words: the Needs you and Running counts under the icon.)* A2 and A2b share everything else; which one ships is choice 5 (§8).
- ⌘\ toggles the view (free today: nothing in `src/shortcuts/keys.ts` binds it); it is rebindable like the others. *(Desk's suggestion, not the person's words.)*

**Narrow window and phone** (mockup C):
- Below 1100 px the view and main don't sit side by side: the view replaces main while open, and the open thread replaces the list, with "‹ Threads" to go back. Close returns to main.
- On the phone, Threads is its own page with the same rows on two lines (name, mark, time; then who and the start of the reply), a search field, filter chips, and the thread page with its reply box.

### 2.4 Marks on the row: what needs the person, what is still running

*Desk's suggestion, not the person's words.* A small pill on the row, never a separate board:

| Mark | When | Same source as |
|---|---|---|
| **Needs you** (amber) | An open needs-you item targets the thread's item or its sessions | `/api/desk/needs-you` |
| **Running** (blue) | Its helper's turn is running or queued, or one of its sessions is working | the helpers PR's helper state, session state |
| **Stopped** (grey) | Its helper is paused: stopped, at a limit, or after failing turns. The thread header says why, from the existing pause words (`paused_said`) | today's pause state |
| **Done** (green) | Its item is closed or its helper ended answered | item state |
| none | A plain thread with nothing attached | |

The tabs filter on the same marks. An open thread with nothing running and no mark shows no pill; its line says "nothing running since 11:20".

### 2.5 Search

**What the person can search:** the text of every message and reply in every thread they can see: main's threads (helpers, Desk's own threads), other agents' DM threads, room threads, and retired channels, **finished and old ones included**. Titles and names match too.

**How it shows** (mockup B):
- The search field at the top of the view holds the query. The list becomes "Results for “…”", with filters: In (every thread, or one), From (anyone, the person, Desk, a helper, a session), When, and **Finished too** (on by default).
- Results are grouped by thread: the thread's name, mark, where and date, then each matching message or reply under it with who, when, whether it is the anchor or a reply, and the match highlighted. Best match first; ties by newest.
- Clicking a match opens the thread beside the list, scrolled to that reply, highlighted, with the in-thread search set to the same words ("2 of 4").
- Replying in a finished thread from a result picks the work back up (§2.2).

**What exists today, and what is added:** §3.3.

### 2.6 Unread

- A thread is unread when it has a reply newer than the person's read point for it. Notes and notices never count.
- Read points already exist per thread (§3.4): reading a thread for 0.5 s in a focused window marks it read, as today (`src/unread/seen.ts`).
- Added: the count per thread on the hub's thread listing, the Unread tab and toggle, the bold rows, the count on the sidebar's Threads row, and rows for DM threads on the Unread page (⇧⌘U), which has none today.

### 2.7 Old channels in the Threads view

Nothing is deleted.
- Each retired channel (§3.5) shows as a thread **on its anchor row** in main, so it appears in the list like any other thread, marked "Old channel" in the where column, with its full history, its title (or `name`, once main has named it), and its last activity time.
- Its messages are searchable like any other thread's (they are already in `session_archive`).
- Replying in it adopts it: a helper takes it over on the same row (§3.5), and it becomes a normal thread.
- Old pointer rows in main (`#Title · …`) open the Threads view on that thread. The old "Move it there / Keep here" card renders as its text, with no buttons.
- Done and archived channels are included, under Finished.

### 2.8 Main's chrome

- `BossConversationWork` ("Desk's work here") goes: the Threads view and its marks are that list.
- The header subline and the activity line say "3 helpers working · 2 need you".

### 2.9 Creation and closing rules, in full

| Event | Result |
|---|---|
| The person writes in main | Main answers, or starts a helper on that ask (`crew.helper start`, with a name). The thread appears at the top of the Threads view |
| The person replies in a thread | That row's helper: started, started again, or told (`tell`) |
| Main starts a session for an ask outside a helper | No channel. The ask's row in main gets a thread; it shows Running in the view |
| The boss makes a goal or task | No channel. A thread on its anchor row (`anchor_row`, written once, §3.2) |
| A helper's ask closes | The helper ends and archives (helpers PR). The thread shows Done and stays searchable |
| A session ends with its item still open and nothing running | The session's end notice reaches main, as today (the Watch hears unheld sessions) |
| An item closes | Its thread shows Done. The thread stays |
| A thread's history is read | Always available. Threads are never deleted |

---

## 3. Hub changes

### 3.1 Threads are helpers; channels no longer open

Kept from the first draft.

- `person::beside` routes `Via::Thread(parent)` of a main conversation to `helpers::on_row(parent)`:
  - **a running helper:** it is told;
  - **an ended helper:** it is started again;
  - **no helper:** one is started through `ensure_helper` for the row's ask, or for a new ask made from the reply when the row has none.
- `channels::thread` and `spread` are removed. `carry_on` no longer calls `spread`.
- `crew.channel` keeps `tell` (a child telling main) and `read` (main reading a helper's or the Watch's transcript), and nothing else. `list`, `open`, `move`, `promote`, `hand`, `take` and `close` are removed from its schema; an old transcript calling them gets "channels are retired; start a helper with crew.helper", with no side effect.
- `crew.helper start` and `crew.start` take `name` (§2.2). `work_items.name` comes in the same PR's additive migration.
- Main's prompt says, in one paragraph, that requests needing more than a quick answer get a helper with a short name, and that answers come under the person's message. The stale "Channels block" text is removed.

### 3.2 The thread listing

`GET /api/desk/conversations/{agent}/threads` today returns `{parent, replies, last_at, authors, working}` (`crates/desk/src/conversations.rs:246-252`; `crates/hub/src/desk_conversations.rs:663-720`), capped at 200 and skipping sealed rollover sessions. It gains, as additive JSON:

```
Thread {
  parent, replies, last_at, authors, working,          // as today; replies count replies only (§2.2)
  name, snippet: { who, text, at },                    // the latest reply, ≤ 160 chars
  mark: "needs" | "running" | "stopped" | "done" | null,
  helper: Option<{ conversation, state, said, sessions, pr }>,
  origin: "main" | "dm" | "slack" | "retired",
  unread: ConversationUnread,                          // §3.4
}
```

- `?before=<last_at>&limit=50` pages it, so the 200 cap goes; sealed sessions are included, so old threads are listed.
- `mark` is one pure function, `threads::mark(item, helper, sessions, needs, now)`, whose `needs` input is the function that feeds `/api/desk/needs-you`, so the two always agree. A contract test checks both routes on one fixture.
- Every goal or task gets an anchor row with `dm::keep_once(anchor_row(…))`, id v5 of main and `thread:{item}`, so two replicas write it once.
- The push `channels_changed` is renamed `threads_changed`, sent when a thread's reply, mark or unread changes. The hub keeps sending `channels_changed` alongside it while `boss.work_channels` is advertised, so an older Desk keeps working. The listing is advertised as feature `desk.threads`.
- Room threads stay on the local hub's rooms API (`GET /api/desk/rooms/{id}/messages?thread=`), which already has per-thread unread (`crates/desk/src/reads.rs:261-340`). Desk merges the two lists (§4.1). The local hub's cap of 50 summed threads (`THREADS_SUMMED`, `reads.rs:497`) is lifted for the listing by paging the same way.

### 3.3 Search: what exists, and what is added

**What exists today.** Hub references are to workforce-public `fca08673`; Desk's to this branch.

| Exists | Where | What it covers |
|---|---|---|
| Room search, ⌘F / ⇧⌘F | Desk `src/rooms/SearchPanel.tsx`, `src/rooms/search.ts:59-121`, `src/hub/client.ts:1180-1189`; hub `GET /api/desk/rooms/search`, `crates/desk/src/api.rs:2375`, SQL `crates/desk/src/rooms.rs:1012-1060` | Full text of every room message **and room-thread reply**, all history, with `websearch_to_tsquery`, `ts_rank`, `ts_headline`; filters `from: in: has: is:thread before: after: on:`. GIN index on `room_messages.search` (`crates/desk/migrations/V002__rooms.sql:19,24`). **Not** DMs, DM threads or channels |
| DM search, ⌘F in a DM | Desk `src/rooms/DmSearch.tsx`, `src/chat/search.ts:24-38`; hub `GET /api/desk/conversations/{agent}/search`, `crates/hub/src/desk_conversations.rs:449-500`, `SessionStore::search_archive` in `crates/common/src/session_postgres.rs:2256-2400` | Full text of **one agent's main DM chain only** (`store.find(DESK_CHANNEL, owner)`, `desk_conversations.rs:458`), older rolled-over sessions included, by prefix `to_tsquery` or `ILIKE ALL`. **Not** DM threads or channels, which live on `desk:thread:<id>` channels |
| Session search | hub `GET /api/sessions/search`, `crates/hub/src/session_handlers.rs:975-1035`, `search_sessions` at `session_postgres.rs:2193-2247` | `plainto_tsquery` over one agent's `session_archive`. Used by the agent tool `sessions.search`. **Desk never calls it**, and it has no thread scoping |
| ⌘K, "Search what Desk remembers" | Desk `src/memory/SearchMemory.tsx`, `src/memory/search.ts:118-141`; hub `GET /api/desk/memory/search`, `crates/desk/src/api.rs:1818-1858` | Hybrid keyword and embedding search over question/answer pairs harvested from coding-agent sessions, and noted decisions, facts and to-dos. **Not** room, DM or thread message text |
| Ask anyone, ⌃⇧K | Desk `src/shell/QuickAsk.tsx:11-92` | Not a search: matches `@name message` to an agent and sends |
| The index that matters | `session_archive.content_tsv`, `to_tsvector('english', content)`, GIN (`crates/common/migrations/sessions/V001__init.sql:53-67`); `session_archive.desk` (room, thread, speaker; `V012__archive_desk_mark.sql`) | Every DM, DM-thread and channel message, append-only, surviving compaction. **It already covers thread and channel text; no person-wide query uses it** |

There is no `pg_trgm` anywhere, so no fuzzy or substring index.

**What is added.**
- **Hub:** `GET /api/desk/threads/search?q=&from=&in=&before=&after=&finished=true&limit=50&cursor=` on each agent hub. One query over `session_archive` joined to `sessions`, for the person (`owner`) and tenant, on channels `desk:thread:%` of every agent the person talks to, plus each main chain's anchor rows:
  - `content_tsv @@ websearch_to_tsquery('english', $q)`, ranked by `ts_rank`, with `ts_headline` snippets, the same query style as room search, so the GIN index is used and the two rank alike;
  - `role IN ('user','assistant') AND tool_data IS NULL`, and not failed, as `search_archive` filters today, so tool output never matches. That filter alone lets working notes and notices through, because they are ordinary assistant rows: the query also drops asides from the archive's `desk` mark column (`V012__archive_desk_mark.sql`), exactly as `DeskMark::is_aside` (`crates/core/src/desk.rs:944-947`: `note`, `notice`, `reacts_to`) does, by one SQL fragment shared with the listing so the two can't drift. A "Notes too" filter turns that off for the rare search into a helper's working notes;
  - joined to the boss `conversations` row by thread channel for `name`, `mark`, origin and `retired_at`, so done, archived and retired channels are included;
  - sealed rollover sessions included;
  - results grouped by thread (`{thread, matches: [{id, who, at, kind, excerpt}]}`), each thread once, ranked by its best match;
  - a keyset cursor on `(rank, ts, seq)`;
  - an additive index `session_archive (tenant_id, session_id, ts)` only if `EXPLAIN` on a seeded 1M-row fixture shows the join scanning; the GIN index stays the filter.
- **Desk:** `src/threads/search.ts` calls that route on each paired hub and the existing rooms search with `inThread` set, and merges them by rank, then time. Rankings are comparable because both use `ts_rank` on `english` vectors.
- **Not added:** semantic (embedding) search over thread text. Keyword search covers the ask; embeddings would need a new passage source for the memory index, and are left for the person to ask for (§8).

### 3.4 Unread per thread: what exists, and what is added

| Exists | Where |
|---|---|
| Per-person read point per DM channel, so per DM thread and per channel | `desk_reads (tenant_id, owner, agent_id, channel)`, `crates/common/migrations/sessions/V013__desk_reads.sql`; read/write `session_postgres.rs:1337-1371`; `PUT /api/desk/conversations/{agent}/read` (`crates/hub/src/desk_conversations.rs:1121-1157`) |
| Counting from a point | `unread_of`, `crates/hub/src/desk_reads.rs:23-60`, capped at 100 |
| Counted today | the main DM (`desk_conversations.rs:1221-1259`) and work channels (`crates/hub/src/boss/state/channels.rs:224-237`). **Plain DM threads get no count** |
| Room and room-thread read points, local hub | `reads (owner, place, at, message)`, `crates/desk/migrations/V013__reads.sql`; places `room:` and `thread:<room>/<thread>` (`crates/desk/src/reads.rs:21-90`); counts `reads.rs:261-340` |
| Desk side | read rule `src/unread/seen.ts`; places `src/unread/places.ts:15-69` (`dm-thread` already a kind); storage `src/unread/reads.ts`; counts `src/unread/summary.ts`; Unread page `src/unread/rows.ts:117-214`, which has **no rows for DM threads or channels** |

**Added:** `unread` on every row of the thread listing (§3.2) from `unread_of`, which already skips asides (`DeskMark::is_aside`, so working notes) and gives `for_you` without notices (`crates/hub/src/desk_reads.rs:34-53`). Bold rows and the counts use `for_you`, so notice rows stop counting. The Unread page gains DM-thread rows from the same listing. No new table.

### 3.5 Retiring today's channels

Kept from the first draft, unchanged in substance.

- **Additive migration** in `migrations_boss` adds `retired_at timestamptz` and `retired_item uuid` to `boss.conversations`.
- **`channels::retire(main)`**, idempotent, runs once per main conversation from the sweep under a lease (`retire:{main}`). For each child with an item that is neither a helper nor the Watch, in one transaction:
  - `store.hand(item, main.id)`;
  - `channel_state = 'archived'`, `archived_at`, `retired_at = now()`;
  - `retired_item = item`, `item = NULL`, freeing the unique index on `(parent, item)` so `ensure_helper` can make a helper for the same ask later;
  - stops any running turn (`TurnControl`);
  - posts one closing line to the child's Slack thread if it has one: "This work moved to your main conversation with Desk."

  Plain threads (no item) are archived with `retired_at` too, so they stop filling the cap of 30.
- **Retired threads can be adopted.** A reply in a retired thread makes `ensure_helper` adopt that row: its clause widens from `channel_state = 'open'` to open rows or archived rows with `retired_at` set; it clears `retired_at` and `archived_at` and reopens the row, because the thread's session id is that row's id.
- **One notice for what came back**, per main conversation, listing every item handed back. Main closes those that are done and names the rest with `crew.work`.
- **Retired children are read-only:** the person's words and Slack replies for one go to main as `Event::Wrote` with the thread's anchor; the runner refuses turns for a child with `retired_at` set.
- POST `/state`, `/move`, `/stop`, `/resume` and POST `/channels` answer 410 Gone with "work channels are retired". GET `/channels` keeps serving (helpers and the Watch), so an older Desk shows no Work column.
- The `channels` setting is accepted but has no effect, and Desk stops showing it. It is **not** switched off, because switching off pauses the Watch and suspends archiving.
- The Watch is never retired.

---

## 4. Desk and phone changes

### 4.1 New and kept

- `src/threads/list.ts` (pure): `parseThread`, `mergeLists(dmThreads, roomThreads)`, `groupByDay(rows, tz)`, `filterRows(rows, {tab, where, unreadOnly})`, `sortRows(rows, sort)`, `markOf(row)`.
- `src/threads/search.ts`: `searchThreads(hubs, filters)` (IO) and `mergeResults` (pure).
- `src/threads/store.ts` (zustand): the listing per hub, loaded and pushed on `threads_changed`; the view's `open`, `selected` and `last`, persisted through `deskState` (`threads.open`, `threads.last`).
- `src/threads/ThreadsView.tsx`: `ThreadsView` (header, Close, tabs, filters, list), `ThreadRow`, `ThreadPane` (the existing DM thread panel, `DmThread.tsx`, with in-thread search reusing `DmSearch`'s match stepping, and Stop and Resume), `ThreadSearchResults`.
- `src/shell/Sidebar.tsx`: a **Threads** row in `side-views`, beside `NeedsRow`, with its unread count, toggling the view.
- `src/shortcuts/keys.ts`: `toggleThreads` (⌘\); ⌘K is unchanged (§8).
- `ThreadChip` gains the helper's state, its `said` line and its facts; clicking opens the view on that thread.
- `src/voice/channels.ts` becomes `voiceTarget(base)`: the open thread if one is open, else main.

### 4.2 Removed, each replaced by the above

| Removed | Replaced by |
|---|---|
| `ChannelPane.tsx` | `ThreadPane`, whose header has Stop and Resume |
| `WorkChannels.tsx` (column, `SideWork`, `WorkSwitcher`, `PaneWork`) | `ThreadsView`; a grid pane opens the view in the narrow layout |
| `workList.ts` | `src/threads/list.ts`. `pointerOf`, `MOVE`, `KEEP` and `offersMove` move to `ChannelRows.tsx`, for old rows |
| `picked.ts` | `threads.last`. The restore key `channels` is dropped on load |
| `startChannel`, `setChannelState`, `stopChannel`, `resumeChannel` | Stop and Resume on the thread header (helpers PR routes) |
| The "A channel for each piece of work" switch (`Updates.tsx:441`) and `channelsOn` | Nothing |
| `BossConversationWork` above main | The Threads view |

`fetchChannels` goes once `/threads` carries `helper`.

### 4.3 Old and new versions

| Desk | Hub | Result |
|---|---|---|
| New | New (`desk.threads`) | Threads view with marks, unread, and search inside replies |
| New | Without `desk.threads` | Threads view from today's `/threads` (no marks or DM-thread unread) and room threads; search covers rooms and each DM's main chain only, and says so in one line |
| Old | New | `/channels` lists no channels, so the old Work column hides itself. Helper answers show in main as replies |

### 4.4 Slack

Replies in a retired channel's Slack thread reach main (§3.5). Helpers answer in main's DM, and their Slack mirroring follows main's.

### 4.5 Phone

- `mobile/core/src/asks.rs` allows `GET …/conversations/<agent>/threads`, `GET …/conversations/<agent>?channel=desk:thread:<anchor>`, and `GET /api/desk/threads/search`. Tests beside the existing refusal tests.
- A **Threads** page in `nav.ts` with the two-line rows, search, filter chips, and the thread page with its reply box (mockup C), rendered from the same `src/threads/list.ts` functions.
- A reply row (`replyTo`) in the phone chat shows a one-line quote of the message it answers; a message with a thread shows the chip.

---

## 5. Mockups

Made in a private design canvas, shown to the person before anything is built. Desk's Night tokens (`src/theme/builtin.ts`) and type (Bricolage Grotesque, Figtree, Geist Mono); all names and text are made up.

| Screen | Shows |
|---|---|
| A1 | Threads open: Desk's sidebar with the Threads row on, the list (search, tabs, filters, rows grouped by day with type icons, unread bold, marks), the Larkspur thread open beside it with its reply box, main narrowed to the right, Close at the top |
| A2 | Threads closed to the Threads row in the sidebar, with its unread count and "opens on Larkspur PRs" hint; main takes the full width |
| A2b | Threads closed to a slim bar of its own with a Threads icon and unread count, like Slack's; main takes the rest of the width |
| B | Search for "rate limit": matches inside replies of a finished old channel, a running thread, a finished thread and a Slack thread; the old channel open at the second match, highlighted |
| C | Phone: the Threads page, and a thread with a needs-you decision and the reply box |

**Superseded:** the first draft's Work board mockup (`preview-harness/mockup.tsx`, `mockup.css`, `mockup.html`) is kept only as the record of the rejected option; its screenshots are removed from this branch. The "before" screenshots in `preview-harness/shots/before/` still show today's channels, and still back §1.

---

## 6. PR plan

Hub PRs follow the helpers PR's merge.

| # | Repo | What | Tests |
|---|---|---|---|
| H0 | hub | **Retire channels first** (§3.5). Additive migration. The idempotent retire sweep. `spread` and `channels::thread` removed. Retired children read-only. 410 on channel writes. Slack closing line. The `channels` setting inert. One notice for what came back. | Migration test (additive). Retire twice is a no-op. It hands items back, frees `(parent, item)`, stops a running turn, and leaves the Watch and helpers alone; it reopens a done or archived Watch. Words and Slack replies to a retired child reach main. Two replicas run it once (lease). An older Desk's `/channels` lists no channels. |
| H1 | hub | **Threads are helpers** (§3.1). Routing, `crew.channel` narrowed, `work_items.name`, `name` on `crew.helper start` and `crew.start`, prompt text. | Routing table for running, ended, no-helper and retired-thread rows. `crew.start` on an unnamed ask refused until named; the ask's title unchanged after naming. Two replicas racing a first reply make one helper. An old `crew.channel open` refused with no side effect. Scripted-CLI e2e: reply in a thread → helper turn → answer row `in_reply_to` the parent. |
| H2 | hub | **Thread listing and unread** (§3.2, §3.4). New fields, paging, sealed sessions, `mark`, replies-only counts and unread, anchor rows for goals and tasks, `threads_changed`. | Pure tests for `mark` across every combination; `needs` agreeing with `/needs-you` on one fixture; unread ignores notes and notices; paging returns every thread of a 600-thread fixture once; sealed and retired threads listed. Route contract snapshot. Anchor rows written once across two replicas. |
| H3 | hub | **Thread search** (§3.3). `GET /api/desk/threads/search`. | Finds a word only in a reply of a finished thread, of a retired channel, and of a sealed session; never matches working notes, notices, tool output or failed rows unless "Notes too" is set; never another person's threads (owner and tenant); groups by thread; cursor pages without repeats; `EXPLAIN` uses the GIN index on the seeded fixture. |
| D1 | Desk | **Helper chips and answer rows.** `ThreadChip` with state, `said`, facts and replies-only counts. Answer rows' one-line quote. The thread draws main's answer rows for its anchor. The thread header counts replies, not notes (`DmThread.tsx:438`). | Vitest per state; an older hub shows today's chip. A thread of only notes says "No replies yet". An answer row appears in main and its thread once each. Shots of every chip state, both themes. |
| D2 | Desk | **Threads view: list, open thread, open and closed** (§2.3, §2.4, §2.6). `src/threads/*`, the sidebar's Threads row with its count, Close, `threads.open` and `threads.last`, ⌘\, the narrow layout, Unread page rows. | Pure tests for merge, group by day (timezone), filters, sort, marks. Component tests: Close folds to the row and main widens; the row reopens on the last thread, or the list when it is gone; state survives a restart; a reply goes to the helper route. e2e against a fake hub with 300 messy threads. Shots of A1, A2 and C at 1440, 1100 and 800, both themes. |
| D3 | Desk | **Search** (§2.5). `src/threads/search.ts`, results, jump to the reply, in-thread search. | Merge of hub and room results by rank; a match in a reply opens the thread scrolled to it; an older hub falls back with its one line. Shots of B, both themes. |
| D4 | Desk | **Remove channel surfaces** (§4.2). Old pointer rows open the view. Voice targets the open thread. Restore drops `channels`. | Removed tests replaced by thread tests. `ChannelRows` still renders old pointer and move rows. The voice target test. The full `rooms` suite green. Shots of an old history with pointers. |
| P1 | Desk (mobile) | **Phone Threads page and search** (§4.5). | `asks.rs` allow and refuse tests. Vitest for the reply quote, chip, Threads page, search and thread page. A screenshot on the iOS simulator. |

**Order:** H0 → H1 → H2 → H3; D1 after H1; D2 after H2; D3 after H3; D4 last. P1 beside D3.

Each PR is small, merged by its session on green CI, and comes with its rendered screenshots.

## 7. Edge cases covered

- **Replies to a thread whose row is not the person's message** (Desk's own row or a pointer row): the helper is anchored there, and a new ask is made from the reply.
- **Thirty open helpers (`MAX_OPEN`):** a reply in a thread gets FULL from the hub, said in the thread, and main is told. With plain threads gone, only real parallel work fills the cap.
- **A helper started again mid-retire:** retire skips helpers and the Watch by role.
- **A thread whose helper failed:** the mark says Stopped, the header says "its turn failed", and replying starts it again.
- **The last thread is gone when the view reopens** (an old retired thread deleted with its agent): the view opens on the list.
- **Several hubs:** the list and search merge per hub; a hub that doesn't answer is named in one line above the list and its threads are left out until it answers.
- **Search with no matches in threads but a match in memory:** the results say so in one line, with "Search what Desk remembers (⌘K)".
- **Old Desk on a new hub, and the other way round:** §4.3.
- **The Watch marked done earlier by POST `/state`:** H0's retire sweep runs `ensure_watch` and reopens it.
- **Marks, Needs you and the Threads row's count disagreeing:** one derivation each (§3.2), and one contract test across the routes.
- **Timezones:** day groups and "Today" use the person's timezone.
- **No threads at all:** the view says "No threads yet. Longer work Desk does for you shows up here."

## 8. Choices only the person can make

1. **What ⌘K does.** Today it searches what Desk remembers (coding-session exchanges and notes). The design leaves it and puts thread search in the Threads view's own search field. The alternative is one box that searches both, with threads first.
2. **Which threads the list holds.** The design holds main's threads, other agents' DM threads, room threads and old channels in one list, with the where filter to narrow it. The alternative is main's threads only.
3. **Whether the Needs you / Running marks and tabs stay** (Desk's suggestion), or the list is plain like Slack's.
4. **Embedding ("meaning") search over thread text**, beyond keyword search. Not in this design.
5. **Where the closed view lives.** Desk already has a wide sidebar, so the design folds Threads to a row in it, under Needs you. The alternative (mockup A2b) is a slim bar of its own beside the sidebar with a Threads icon, closer to Slack's look and to the person's own words; it leaves the sidebar as it is and only moves Threads out of it.
