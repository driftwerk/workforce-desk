# Work channels go: one conversation, helpers answer under each message, and a short live Work board (DW-1231)

Part of DW-1231 (Desk's front door). This design **replaces §5 and PR 5** of the front-door design (workforce `designs/dw-1231-desk-front-door.md`, branch `dw-1231-front-door-design`). Those parts said "keep channels and make each one explain itself". This design builds on the open hub PR for helpers (`crew.helper`, branch `dw-1231-helpers`, called "the helpers PR" below), and its hub PRs land after that one.

Linear is refusing new tickets today ("usage limit exceeded"), so every PR here goes under DW-1231.

## In plain words

**What the person said, in short:** there is no visible logic to when a channel is made, nearly all of them are empty, the list is too long to scan for one to talk in, so they talk to Desk in main instead, and channels as a concept don't work for them.

**Why the channels feel random.**
- Every message you send Desk becomes a request on its work list, named after the first line of what you wrote.
- After each of Desk's turns, the hub opens a channel for any request where a session has been started. Desk is never told this rule.
- So a channel opens whenever a session happens to start for one of your messages. It is named after the start of your message. It stays open until Desk remembers to close that request, which it usually doesn't.
- The session finishing closes nothing.

**Why they are empty.**
- A channel shows only what its own side conversation wrote.
- Its brief goes to that conversation's inbox, not to the screen.
- The cards about its sessions' turns are never drawn.
- What's left is that conversation's routine notes, folded into "57 working notes · Show them", while the header says "57 REPLIES".

**Why you end up in main.** Main is where Desk answers you. A channel is a second place to look, picked from a list of 20+ half-sentences that all say "nothing running".

**After this change.**
- **One conversation.** You talk to Desk in main, as you would in Claude Code. Quick questions are answered right there.
- **Parallel work answers under your message.** When something takes longer, Desk starts a helper (the helpers PR) and says so in a line. The helper works beside main, and its answer comes as a reply under the message it answers, Slack-style.
  - The chip under your message says where it stands in words: "Desk checked the larkspur PRs: merged #41 and #42; sessions are rebasing #43 and #44 · 4 replies".
  - To talk about that one piece of work, you reply in its thread. There is no other place to find.
- **A short live Work board**, not a list of chat rooms.
  - One row per piece of work, named in plain words: what it is, where it stands, its sessions and PRs, and what it waits on.
  - Rows are grouped Needs you, Working, Waiting, Stalled. Finished today is folded, and older work leaves the board.
  - Clicking a row opens its thread in main.
- **The hub stops making channels.** Today's channels are retired without losing anything:
  - their open work goes back on main's list;
  - their history stays readable as threads in main;
  - anything said to them later reaches main.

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

---

## 1. What's broken, with evidence

`H` is the hub, workforce `origin/main` 9ab036d. `A` is Desk, workforce-desk `origin/main` ac0da2cb.

**About the screenshots.** The "before" screenshots are Desk's real components (Sidebar, Rooms, WorkChannels, ChannelPane), rendered against a fake hub fed with seeded data that copies the shape of the screenshots the person shared. The channel titles, pointer wording and "57 notes" are seeded, not captured from a real hub.
- `preview-harness/shots/before/main-night.png`, `main-day.png`: the Work column of 17+ channels named after his messages, nearly all "nothing running", beside main's `#… · started a session on it` pointer lines.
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
| **Work board** | At a glance: what's in flight, what needs me, what's stuck. One click to the thread | Main's work list, which the hub already keeps |
| **Needs you** | The things only the person can settle | DW-1231 front-door §3, unchanged. The board's and the chip's "needs you" come from the same items |

### 2.2 Threads are helpers

- **A reply in any thread of main goes to that row's helper.**
  - If the row has no helper, the hub starts one through `ensure_helper`, which already adopts a thread on that row. Its brief is the thread so far.
  - Plain threads (children with no item) are no longer made, so nothing is left open forever or fills the cap.
- **A reply in a finished thread** (helper ended) starts that helper again with the reply as its brief: `start` reopens it, as the helpers PR does. The person never talks into a dead room.
- **A piece of work's name** is a short plain-words name, kept apart from the person's words.
  - `work_items` gains an additive `name text` column. The title, which holds the person's words (`words_of` falls back to it), is never overwritten, so a brief always quotes what the person really wrote.
  - `crew.helper start` takes a required `name` (≤ 60 characters).
  - `crew.start` takes `name` too, and requires it when the item it starts a session for is an ask with no name yet. Without one, it refuses with "name this piece of work in a few words (name)". So no ask can reach the board under its first line.
  - `crew.work` can set or change `name`.
  - The board and the thread header show `name`, falling back to the title clipped to 48 characters, which is only reachable for items made before this change (§3.3).
- **Where answers show.**
  - A helper's progress, and the person's follow-ups, live in the thread.
  - Its answer is posted as today (`told_at`): a row in main, `in_reply_to` the person's message. Main draws that row with a one-line quote of the message it answers ("↳ answering “check quarry prod…”"), so answers are never hidden in a fold, and the phone sees them.
  - The thread also draws main's rows whose `in_reply_to` is its anchor, in time order among its own rows, so the thread holds the whole exchange.
  - A thread's reply count is those answer rows plus the person's and Desk's words in the thread. Notes and notices never count.
- **The chip under the message** shows:
  - the helper's state: working, needs you, answered, stopped;
  - its latest line to the person (≤ 120 characters);
  - its sessions and PR;
  - the reply count, counting replies only and never notes.

  The hub sends these on `/threads` (§3.2).
- **When a helper ends, it gives its work back** (`end` in the helpers PR): sessions still running are handed to main and heard by the Watch.
  - In the mockup's larkspur thread, the ask stays open while the sessions rebase, so the helper keeps it and reports in the same thread. The helper ends only once its ask is closed.

### 2.3 The Work board

**What makes a row.** A row is a top-level open item of main's work list that has work outside the conversation:
- a helper holds it;
- a session holds it or anything under it;
- it is a goal or task the boss made;
- or a needs-you item points at it.

An ask that main answered on the spot never becomes a row.

**Groups.** Each row's group is a pure function, `board::stands(item, helper, sessions, needs, now) -> Stand`:

| Group | When |
|---|---|
| **Needs you** | An open needs-you item targets it or its sessions. Same derivation as `/api/desk/needs-you` |
| **Working** | Its helper's turn is running or queued, or one of its sessions is working |
| **Waiting** | Item state `waiting`, with what it waits on (`waiting_on`) |
| **Paused** (shown inside Working, with its reason) | Its helper is paused: stopped, at the plan's or a budget's limit, or after failing turns. The line says why and what ends it, from the existing pause words (`paused_said`) |
| **Stalled** | Open and not paused, with nothing running and nothing it waits on for longer than `STALL_AFTER` (30 minutes). The sweep sends main **one** notice per sweep listing every newly stalled item (dedupe on the sorted item set), so Desk restarts each one or closes it. A row still stalled a day later is listed again in the next day's batch, never more often. The row stays on the board, honest, until Desk or the person acts; the person can close it from the row |
| **Finished today** | Closed since local midnight. Folded, as a count, opening to the rows |

**Length.**
- Open groups show at most 8 rows in total, most pressing first: needs you, then working by last activity, then waiting, then stalled.
- The rest fold into "and N more", which opens in place.
- Closed items older than today leave the board, but stay reachable from search and from their threads.

**Each row shows:**
- the title;
- one line in plain words: the helper's last line to the person, or the latest digest headline, or what it waits on, or "Nothing running since 11:20";
- small facts: its sessions, PR and ticket;
- a needs badge.

**Acting on a row.** Its menu has Mark done (closes the item), Stop (stops its helper, which is the helpers PR's `stop`), and Resume (lifts a pause, through the same resume rules as today's channels). The thread header has Stop and Resume too. These replace the channel header's buttons.

**Clicking a row** opens its thread beside main: the anchor row's thread, the same panel as today's DM thread. An item that came from Slack or from a goal has a hub-written anchor row (`anchor_row`); see §3.2 for the items that have none yet.

**Unread.** A row is bold while its thread has a reply the person hasn't read, using the read points Desk already keeps for DM threads. Notes never count.

**Layout: one component, two layouts (recommended).**
- **A**, a 272-pixel column beside main, when the conversation has room (stage ≥ 1100 px).
- **B**, a strip above the composer ("In progress (7) · 1 needs you · 4 working · 1 waiting · 1 stalled") that expands upward, in narrow windows, grid panes and the side panel.
- The person hasn't chosen yet. The choice is isolated in PR D3 (§6), so building either one is a single switch, and everything else is shared.

### 2.4 Main's chrome

- `BossConversationWork` ("Desk's work here") goes, because the board is that list.
- The header subline and the activity line say "3 helpers working" (front-door §6.1).
- Old pointer rows (`#Title · …`) and the "Move it there / Keep here" card still render as history:
  - a pointer opens the thread on that channel's anchor;
  - the move card shows as its text, with no buttons.

### 2.5 Creation and closing rules, in full

| Event | Result |
|---|---|
| The person writes in main | Main answers, or starts a helper on that ask (`crew.helper start`, with a title) |
| The person replies in a thread | That row's helper: started, started again, or told (`tell`) |
| Main starts a session for an ask outside a helper | No channel. The item shows on the board by its session; its thread is the ask's row |
| The boss makes a goal or task | No channel. A board row whose thread is its anchor row |
| A helper's ask closes | The helper ends and archives (helpers PR). Its row moves to Finished today |
| A session ends with its item still open and nothing running | After `STALL_AFTER`, a Stalled row, and main is told once |
| An item closes | Its row goes to Finished today. Its thread stays |
| A thread's history is read | Always available. Threads are never deleted |

---

## 3. Hub changes

### 3.1 Threads are helpers; channels no longer open

- `person::beside` routes `Via::Thread(parent)` of a main conversation to `helpers::on_row(parent)`:
  - **a running helper:** it is told;
  - **an ended helper:** it is started again;
  - **no helper:** one is started through `ensure_helper` for the row's ask, or for a new ask made from the reply when the row has none.
- `channels::thread` and `spread` are removed. `carry_on` no longer calls `spread`.
- `crew.channel` keeps `tell` and `read`, and nothing else:
  - `tell` from a child (a helper or the Watch) is how it tells main, as both prompts already say (helpers branch channels.rs:885, 1045; prompt.rs:24, 81);
  - `read` lets main read a helper's or the Watch's transcript;
  - main tells a helper with `crew.helper tell` and lists helpers with `crew.helper list`, so `crew.channel` has no second way to do either.

  `list`, `open`, `move`, `promote`, `hand`, `take` and `close` are removed from its schema. An old transcript calling them gets "channels are retired; start a helper with crew.helper", with no side effect.
- `crew.helper start` and `crew.start` take `name` (§2.2). `work_items.name` comes in the same PR's additive migration.
- Prompt changes:
  - main's prompt says, in one paragraph, that requests needing more than a quick answer get a helper with a short title, and that answers come under the person's message;
  - the stale "Channels block" text is removed.

### 3.2 The board and the threads listing

- **Every row has a thread.** When an item first becomes a row and has no anchor row in main (a goal, a task, or an ask from Slack or a thread with no helper yet), the board read ensures one with `dm::keep_once(anchor_row(…))`. Its id is deterministic (v5 of main and `board:{item}`), so two replicas write it once.
- **New pure module `boss/board_rows.rs`:** `rows(items, children, sessions, needs, now, tz) -> Board`. It holds `stands` (§2.3), the ordering, the cap of 8 and the Finished-today cut.
  - `needs` comes from the same function that feeds `/api/desk/needs-you`, so all three counts agree.
- **New route** `GET /api/desk/conversations/{agent}/board?scope=main` returns `{rows: [Row], more: usize, finished_today: [Row]}`, where:

  ```
  Row {
    item, handle, title, kind,
    stand: "needs" | "working" | "paused" | "waiting" | "stalled" | "finished",
    line,
    anchor,
    helper: Option<{ conversation, running, queued }>,
    sessions: [{ id, name, state }],
    pr, ticket, needs, since, finished_at,
    unread: Option<ConversationUnread>
  }
  ```

  - Every field is additive JSON.
  - The route is advertised as feature `boss.board`, for main families only, as `boss.work_channels` is today (gateway.rs DM_ALONE).
- `GET …/threads` gains, per thread: `helper: Option<{ state, said, title, sessions, pr }>` and `replies` that count replies only.
  - It is read from the helper child, including archived ones, by anchor, plus its last `told_at` row.
- The hub-link push `channels_changed` is renamed `board_changed`, and sent wherever a board input changes:
  - item state or holder;
  - helper start or end, a turn starting or ending;
  - a session's state;
  - a need raised or settled.

  The hub keeps sending `channels_changed` alongside it while `boss.work_channels` is advertised, so an older Desk keeps working.
- **Stall notices** run in the existing per-replica sweep (runner.rs:363) under the existing nudge lease. They are deduped by `UNIQUE (conversation, dedupe)`, so two replicas send one.

### 3.3 Retiring today's channels

- **Additive migration** `migrations_boss/V024__retired.sql` adds `retired_at timestamptz` and `retired_item uuid` to `boss.conversations`.
- **`channels::retire(main)`**, which is idempotent and runs once per main conversation from the sweep under a lease (`retire:{main}`). For each child with an item that is neither a helper nor the Watch, it does all of the following in one transaction:
  - `store.hand(item, main.id)`;
  - `channel_state = 'archived'`, `archived_at`, `retired_at = now()`;
  - `retired_item = item`, `item = NULL`. The unique index on `(parent, item)` is then free, so `ensure_helper` can make a helper for the same ask later. Today it refuses with "ask has a channel of its own";
  - stops any running turn (`TurnControl`);
  - posts one closing line to the child's Slack thread if it has one: "This work moved to your main conversation with Desk."

  Plain threads (no item) are archived with `retired_at` too, so they stop filling the cap of 30.
- **Retired threads can be adopted.** When the person replies in a retired thread on one of their messages, `ensure_helper` adopts that row: its adoption clause widens from `channel_state = 'open'` to rows that are open, or archived with `retired_at` set. It clears `retired_at` and `archived_at` and reopens the row, because the thread's session id is that row's id and a new insert would collide.
- **One notice for what came back.** Retire sends main a single notice per main conversation, listing every item it handed back. Main closes those that are done and names the rest with `crew.work`. Until then, those rows show their clipped title.
- **Retired children are read-only.**
  - `beside` sends the person's words for a retired child to main as `Event::Wrote` with the thread's anchor, and main hands it to a helper (§3.1).
  - Slack replies to a retired child's thread take the same path.
  - The runner refuses turns for any child with `retired_at` set (an adopted one has it cleared).
- POST `/state`, `/move`, `/stop`, `/resume` and POST `/channels` answer 410 Gone with "work channels are retired".
- GET `/channels` keeps serving (helpers and the Watch, with no channels), so an older Desk shows no Work column and falls back to plain main.
- The `channels` setting is still accepted in config and API, but has no effect. Desk stops showing it. It is **not** switched off, because switching off pauses the Watch and suspends archiving (switch.rs:25-67).
- The Watch is never retired.

---

## 4. Desk and phone changes

### 4.1 New and kept

- `src/chat/board.ts`: `fetchBoard`, parsing to `BoardRow` (as `channels.ts` parses today), and `boardKey(base)` in the chat store, loaded and pushed as channels are now.
- `src/rooms/board.ts` (pure):
  - `groupsOf(rows)`;
  - `lineOf(row)`;
  - `stepsOf(groups, finishedOpen)` and `jumpsOf(groups, q)`, the current ⌘K and ⌥↑/↓ behaviour moved from workList.ts and pointed at threads;
  - `layoutOf(width): "column" | "strip"`.
- `src/rooms/WorkBoard.tsx`: `WorkBoard`, with `BoardRow`, `BoardGroup`, `BoardColumn` and `BoardStrip` sharing the same rows. Rows open `openDmThread(base, row.anchor)`.
- `ThreadChip` gains the helper's state, its `said` line and its facts. `StartedChip` is unchanged.
- `src/voice/channels.ts` becomes `voiceTarget(base)`: the open thread if one is open, else main.

### 4.2 Removed, each replaced by the above

| Removed | Replaced by |
|---|---|
| `ChannelPane.tsx` | The thread panel, whose header gains Stop and Resume |
| `WorkChannels.tsx` (column, `SideWork`, `WorkSwitcher`, `PaneWork`) | `WorkBoard` (column or strip); a grid pane uses the strip |
| `workList.ts` | `board.ts`. `pointerOf`, `MOVE`, `KEEP` and `offersMove` stay, moved into `ChannelRows.tsx`, for old rows |
| `picked.ts` | Thread state in `ui.dmThreads`. The restore key `channels` is dropped on load |
| `startChannel`, `setChannelState`, `stopChannel`, `resumeChannel` | The board's Mark done, Stop and Resume (H2 routes) |
| The "A channel for each piece of work" switch (`Updates.tsx:441`) and `channelsOn` | Nothing |
| `BossConversationWork` above main | The board |

`fetchChannels` stays only as long as the chat store needs it to find helpers by anchor for the chip. Once `/threads` carries `helper`, it goes too.

### 4.3 Old and new versions

| Desk | Hub | Result |
|---|---|---|
| New | New (`boss.board`) | Board and helper chips |
| New | Without `boss.board` | Main with its threads, and no board. A channel there is reached as the thread it already is, on its anchor row |
| Old | New | `/channels` lists no channels, so the old Work column hides itself (`hasWork` is false). Helper answers show in main as replies |

### 4.4 Slack

Replies in a retired channel's Slack thread reach main (§3.3). Helpers answer in main's DM, and their Slack mirroring follows main's, as the helpers PR does.

### 4.5 Search

`SearchMemory` labels hits from a retired channel with its title and opens the thread on its anchor.

### 4.6 Phone

- `mobile/core/src/asks.rs` allows:
  - `GET /api/desk/conversations/<agent>/threads`;
  - `GET /api/desk/conversations/<agent>?channel=desk:thread:<anchor>`;
  - `GET /api/desk/conversations/<agent>/board`.

  Tests sit beside the existing refusal tests.
- `Chat.tsx`:
  - a reply row (`replyTo`) shows a one-line quote of the message it answers;
  - a message with a thread shows the chip (the shared `ThreadSummary` from `src/chat/thread.ts`), and tapping it opens a new `thread` page in `nav.ts`.
- An "In progress (n)" strip sits above the phone composer, from `/board`, rendered with the same `board.ts` functions.
- A needs-you item with an anchor gets "Open the thread".

---

## 5. Mockup

Made in `preview-harness/mockup.tsx` with Desk's real Sidebar component, `src/styles/*.css`, and theme tokens applied by `applyTheme` from `src/theme/builtin.ts`.
- Every class is Desk's own: `side-row work-row`, `thread-bar thread-chip`, `msg`, `composer`, `dot-*`, `badge`.
- `mockup.css` uses only token variables, with no colour literals.
- The seeded day uses Northwind, Larkspur, Quarry, Kestrel and Bramble. Needs you agrees everywhere: sidebar 1, board 1, chip 1.

| Shot | Night | Day |
|---|---|---|
| A: main with helper chips, Work board column | `preview-harness/shots/design/a-night.png` | `a-day.png` |
| A with the larkspur thread open | `a-thread-night.png` | `a-thread-day.png` |
| B: main with the In progress strip | `b-night.png` | `b-day.png` |
| B with the strip expanded | `b-open-night.png` | `b-open-day.png` |

To run it: `npx vite --config preview-harness/vite.config.ts --mode harness`, then `PAGE=mockup W=1440 H=940 node preview-harness/shoot.mjs <dir> <name> "opt=a&theme=night" ""`. The "before" page is `PAGE=index` with `channel=<anchor>`.

---

## 6. PR plan

Hub PRs follow the helpers PR's merge.

| # | Repo | What | Tests |
|---|---|---|---|
| H0 | hub | **Retire channels first** (§3.3, moved ahead so no live channel holds an item when threads start routing to helpers). `V024__retired.sql`. The idempotent `channels::retire` sweep runs on every sweep, so a channel opened by an old replica during a rolling deploy is retired on the next pass. `spread` and `channels::thread` are removed. Retired children are read-only. 410 on channel writes. Slack closing line. The `channels` setting goes inert. One notice for what came back. | Migration test (additive). Retire twice is a no-op. It hands items back, frees `(parent, item)`, stops a running turn, and leaves the Watch and helpers alone. It reopens a done or archived Watch. Words and Slack replies to a retired child reach main as `Wrote`. Two replicas run it once (lease). An older Desk's `/channels` lists no channels. |
| H1 | hub | **Threads are helpers.** `beside` routes thread replies to the row's helper (tell, start again, start, or adopt a retired thread). `crew.channel` is narrowed to child-to-main `tell` and `read`. `work_items.name`, and `name` on `crew.helper start` and `crew.start`. Prompt text. | Rust unit: routing table for running, ended, no-helper and retired-thread rows. `crew.start` on an unnamed ask is refused until it gets `name`. The ask's title (the person's words) is unchanged after naming. Two replicas racing a first reply make one helper (unique index). An old `crew.channel open` gets a refusal with no side effect. Scripted-CLI e2e: the person replies in a thread → helper turn → answer row `in_reply_to` the parent. |
| H2 | hub | **Board.** `board_rows.rs` (pure). `GET /board`, feature `boss.board`. Anchor rows ensured for rows without one. Board routes for Mark done, Stop and Resume. `/threads` gains `helper` and replies-only counts. `board_changed` push. The batched stall sweep. | Pure tests for `stands` across every combination (needs > working > paused > waiting > stalled), the cap and order, the Finished-today cut in the person's timezone, and needs agreeing with `/needs-you` on the same fixture. Route contract snapshot. Stall notice sent once across two replicas. |
| D1 | Desk | **Helper chips and answer rows.** `ThreadChip` shows state, `said`, facts and replies-only counts from `/threads`. Main's answer rows show their one-line quote. The thread draws main's answer rows for its anchor. The thread header counts replies, not notes (DmThread.tsx:438). | Vitest per state; an older hub shows today's chip. A thread made only of notes says "No replies yet", never "57 replies". An answer row appears in both main and its thread, once each. Rendered shots of chips in every state, both themes. |
| D2 | Desk | **Work board data and rows.** `chat/board.ts`, `rooms/board.ts`, `WorkBoard` rows and groups. Rows open threads. ⌘K and ⌥↑/↓ over rows. Unread from thread reads. | Pure tests for grouping, lines, steps and jumps. Component tests: a click opens the thread; Finished today folds; "and N more". e2e against a fake hub with 40 items (cap holds). Shots with 40 messy items, both themes. |
| D3 | Desk | **Layout.** Column ≥ 1100 px, strip below that and in panes and the side panel (`layoutOf`). The A/B choice lives here alone. | Layout tests at each width; the pane uses the strip. Shots at 1440, 1100 and 800, both themes. |
| D4 | Desk | **Remove channel surfaces** (§4.2). Old pointer rows open threads. Voice targets the open thread. Search labels. Restore drops `channels`. | Removed tests replaced by thread and board tests. `ChannelRows` still renders old pointer and move rows. The voice target test. The full `rooms` suite green. Shots of an old history with pointers. |
| P1 | Desk (mobile) | **Phone threads and strip** (§4.6). | `asks.rs` allow and refuse tests. Vitest for the reply quote, thread chip, thread page and strip. A screenshot on the iOS simulator. |

**Order:** H0 → H1 → H2 → D1 → D2 → D3 → D4. P1 can run beside D2 once H2 is merged.

Each PR is small, merged by its session on green CI, and comes with its rendered screenshots.

## 7. Edge cases covered

- **Replies to a thread whose row is not the person's message** (Desk's own row or a pointer row): the helper is anchored there, and a new ask is made from the reply.
- **Thirty open helpers (`MAX_OPEN`):** a reply in a thread gets FULL from the hub, said in the thread, and main is told. With plain threads gone, only real parallel work fills the cap.
- **A helper started again mid-retire:** retire skips helpers and the Watch by role.
- **A thread whose helper failed:** the chip says "stopped · its turn failed", and replying starts it again (`failed` in the helpers PR).
- **Old Desk on a new hub, and the other way round:** §4.3.
- **The Watch marked done earlier by POST `/state`:** H0's retire sweep runs `ensure_watch` and reopens a done or archived Watch, fixing that leak.
- **Board, threads and Needs you disagreeing:** one derivation (§3.2), and one contract test across the three routes.
- **Timezones:** Finished today uses the person's timezone, as `owed_again` does.
- **Nothing on the board:** the column shows "Nothing in flight", and the strip hides itself.
