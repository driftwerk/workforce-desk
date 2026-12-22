# DW-971 · Board plans move to a right-hand Plans panel

Approved mockup: artboard A ("Plan as a panel on the right of the board", `project/Main.dc.html`). Its colours are placeholders; every colour here is a Desk theme token.

## Problem

On a board, `BoardPlans` draws a line per plan above the columns and, for the plan shown, its whole `PlanCard`, in a band up to 65vh tall. A plan selected squashes the columns into a strip. A plan's tickets can't hide the done ones.

## Outcome

- The columns always take the board's full height. `BoardPlans` and its band go.
- A Plans panel (400px) docks on the right of the columns. A **Plans** toggle in the board header opens and closes it (`aria-pressed`, `aria-controls`), highlighted while open.
- No plan selected: "Plans on this board", "n active · n finished", **New plan**. A card per plan not over (status pill, goal, progress bar, counts, a line on what it needs or why it is paused). Finished and ended plans fold behind "Show n finished plans", each with its finish date. A card or a finished line selects that plan.
- A plan selected: "‹ All plans", the status pill, a ⋯ menu, the goal, the bar, "n of m done · n running · up to n at once", Pause/Resume and Edit, a **Hide done** checkbox, then the plan's tickets grouped into **Doing, Ready, Waiting, Done**. Each row: key, title and (Waiting, Doing) why. Clicking a row opens the ticket. A row expands to everything the card's ticket line shows today.
- Hide done is on by default; with done tickets hidden, "Show n done" brings them back.
- Open/closed and Hide done are remembered per board.
- Narrow board: the panel overlays the columns.
- A ticket's panel opening beside the board never fights the Plans panel: the two are side by side (the ticket's is a Stage column outside the board), and the Plans panel narrows to make room before it ever overlays.

## Data: nothing new from the hub

The hub already sends all of it. `BossPlanDetail.tickets` carries each ticket's `state`, `needs`, `heldBack`, `held`, `starting`, `assignee` and `sessionClosed`. Desk's `ruled` and `progress` already classify them. A done or dropped plan's `updatedAt` is when it finished: the hub sends no separate end time, and none is needed. No hub PR, and no `hub.ref` bump.

## Design

### 1. One selection: `useBoard.plan`

The board's shown plan is already `useBoard.plan`. The Plan `<select>`, a card's plan chip and `openPlanOnBoard` (DM card, Settings) all write it. The panel reads and writes the same field: a card calls `showPlan(id)` and "‹ All plans" calls `showPlan(null)`. The Plan filter and the panel can't disagree, because there is one state.

A plan can get selected while the panel is closed (from the select, a chip, the DM's "Open on board"). The board would then filter with nothing saying why. So one effect in `Board` opens the panel for that board, and pins it open (`plans: true`), whenever `plan` changes to a plan. Pinning means the panel doesn't close under the person when the plan they're looking at ends. They may close it again, and it stays closed while that plan stays selected.

The Plan select's "Every plan" option reads **Plan: all**, as the mockup's chip does.

### 2. Preferences: `board/views.ts`

`BoardView` gains `plans?: boolean` (panel open) and `hideDone?: boolean`. `readView` keeps them only when they are booleans, as it keeps the other fields only when valid. They live under `ui.boardViews` in the restore store with the board's order and filters, so they are per board and survive restarts.

Defaults, as pure helpers in `views.ts`:
- `plansOpen(view, going, overlay)` is `view.plans ?? (going && !overlay)`. A board with a plan going opens with the panel, if it fits beside the columns. A board with none going (no plans, or only finished ones) starts closed, so it isn't narrower for nothing, and a board too narrow for it never has its columns covered unasked. Once the person toggles it, or chooses a plan, their choice holds.
- `hidesDone(view)` is `view.hideDone ?? true`.

### 3. One classifier: `standOf` in `crew/plan.ts`

`progress()`'s per-ticket switch moves into an exported pure `standOf(t, states): Stand | null`, where `Stand` is `"done" | "doing" | "review" | "ready" | "blocked" | "waiting"` and null means dropped. `progress` counts through it, unchanged in behaviour: the shared hub fixtures keep it honest. The panel's groups use the same function, so the counts and the groups can't drift.

`planGroups(tickets: BossPlanTicket[])` (pure, `crew/plan.ts`) returns the four groups in order: `{ id: "doing" | "ready" | "waiting" | "done"; rows: { ticket: BossPlanTicket; why: string | null }[] }[]`.
- **Doing**: `doing` and `review` (plus To do being started or assigned, which `standOf` already counts as doing).
- **Ready**: startable.
- **Waiting**: `waiting` and `blocked`.
- **Done**: done, and dropped (said "dropped"), so a dropped ticket stays reachable as on the card's waves. `progress` counts a dropped ticket nowhere, so Done's heading and Show link count them apart ("Done · 2 · 1 dropped", "Show 2 done, 1 dropped"); every other group matches its counts.

Rows go in wave order (`waves(...).flat()`), so each group reads in the order the plan runs. `why`, first match wins:
- "held: …" (the breaker's `held`)
- "needs you: …" (`heldBack`)
- "after ACM-3 (dropped)" (a need dropped)
- "after ACM-1, ACM-2" (needs not done yet; a need outside the plan reads "a ticket outside the plan")
- "in Backlog"
- "in review"
- "starting"
- otherwise none

### 4. The panel reuses `PlanCard`

"Nothing is lost" covers everything `WholePlan` does: approve and cap, turn down, Continue, the plan-limit Answers, the change diff, refusals, held, stale, spend, PlanDefaults, PlanEditor, a draft's engine/model pickers, Drop with its stop/leave choice, the revision, PlanGroup, plus End plan and Remove from the plan line's menu. None of it is reimplemented. `PlanCard`'s `onBoard: boolean` becomes `panel?: PlanPanel`:

```ts
interface PlanPanel { onBack: () => void; hideDone: boolean; onHideDone: (on: boolean) => void }
```

With `panel` set, `WholePlan` keeps every part it has and changes only its layout:
- **Head.** "‹ All plans" (`onBack`), the pill, and a ⋯ `PlanMenu` holding End plan…, Drop…, and Remove (once over). Then the goal, a meta line (board · boss's plan, `PlanGroup` with Change group, the `rev n` chip), the bar, `progressLine` plus "up to n at once", spend, the cap, the legend, and a row with Pause/Resume, Edit, and the Hide done checkbox. Pause/Resume, Edit and Drop are one JSX value each, placed in the head (panel) or the foot (DM card).
- **Body (scrolls).** Notices, a draft's defaults, then the editor or `PlanTicketGroups`.
- **Foot (sticks to the bottom).** Only while it has something to say: the drop choice, the paused note, Answers, Continue, Turn down, the cap, Approve, or a problem. It stays observed by the "seen" tracker, as today.
- The not-yet-read state shows "‹ All plans" too, so the panel is never a dead end.

`TicketRow` splits: `TicketFacts` (machine, engine/model or their pickers, folder, taken on from, needs, own worktree, starting, held, waits for you, state, What it starts with) is what `TicketRow` shows after its key and title. `PlanTicketGroups` shows it when a row is expanded. A taken-on ticket's external link (`AdoptedKey`) shows there too. Opening a ticket on its own board (`openOnItsBoard`) is shared by `AdoptedKey` and the panel's rows.

`PlanTicketGroups`: for each non-empty group, a heading with a token-coloured dot (`--working`, the ready mix, `--blocked`, `--done`) and "Doing · n", then a list. Each row has an open button (key, title, why) and a details toggle (`aria-expanded`, `aria-controls`). With Hide done on, Done is left out, and "Show n done" turns Hide done off (when n > 0).

`PlanRowMenu` becomes the exported `PlanMenu({ plan, busy, onRemove, onDrop? })`. Settings' `PlanRow` uses it without `onDrop`; the panel uses it with. `PlanRow`'s board-only toggle mode (`open`, `controls`) goes: only Settings draws rows now.

### 5. `board/PlansPanel.tsx`, replacing `BoardPlans.tsx`

`PlansPanel({ id, plans, shown, finished, onFinished, onNew, newWhy, onClose, overlay })` draws an `<aside aria-label="Plans">`:
- `shown` in `plans`: `<PlanCard mentioned panel>`, with `onBack: () => showPlan(null)`, and hide-done read from and written to the board's view.
- Otherwise the list: a header (title, counts, New plan, disabled with `newWhy` when no plan can be made, as the menu's Make a plan… is), cards for the plans not over, "Show n finished plans" (`finished` and `onFinished`, still `Board`'s state, which drives the lazy full read of finished plans), and the finished lines. With no plans: "No plans on this board yet."

A list card's counts and bar come from `usePlanProgress` (the live tickets when read, else the hub's `plan.progress`), shared with `PlanRow`, as are `PlanBar` (the segment bar, also the card's) and `countsLine`. Under its note it says the hub's refusal, as the old plan line did. Its name is "Plan: goal", described by its standing, counts, note and refusal. Its note is a pure `planNote(plan, progress)` in `crew/plan.ts`, first match wins:
- a draft: "Draft: waits for you to review it"
- a change waiting: "A change waits for you"
- paused: `pausedLabel(p, "Paused", true)`
- held: "New starts held: …"
- `full(...)`
- "Next ACM-1, ACM-2 when a slot frees"
- otherwise none

`over` (done or dropped) moves to `crew/plan.ts`, beside `standing`.

### 6. `Board` layout

- The header gets the Plans toggle (`chip-btn`, `aria-pressed`, `aria-controls`) after the Plan select, shown on every main board (not in a grid's pane). The panel is where New plan lives, so the toggle shows even with no plans. Make a plan… stays in the board menu.
- Under the header, the sync bar, the left shelf and the pick bar stay full width. Then `.board-body` (a row, `position: relative`, `container: board-body / inline-size`) holds `.board-stage` (`container-type: inline-size`, flex 1) with the columns, and the panel. `.board-cols` sizes its columns from `100cqw`, so the stage being the container sizes them to the space left beside the panel.
- Docked, the panel is `clamp(300px, 36cqw, 400px)` of the body: 400px on a wide board, narrowing to 300px as the body does (a ticket's panel opening beside the board, a smaller window), so the columns keep room.
- Overlay: below `PANEL_OVERLAY_PX` (640px) of body width, too narrow for 300px of panel and a column, the panel (300px) is absolute over the columns' right edge with the theme's `--shadow-soft`. A test reads board.css to keep the query and the constant in step. A container query does the layout. A width hook (`useNarrow`, generalised to take its width, measured before paint) tells the code it overlays. Then Escape (not already handled, and not from a text field) closes it and returns focus to the toggle, and opening it from the toggle moves focus to the panel, once.
- Focus: what the panel shows changing (a card chosen, ‹ All plans, the plan removed) with focus lost brings focus back to the panel; Show n done moves it to the Done heading.
- A ticket opened from the panel on another board (one the plan took on) shows that board with the plan still chosen there.
- Grid panes get no panel, as today.

### 7. Styles

All in `board.css`, all tokens: `--surface`, `--raised`, `--border`, `--text`, `--muted`, `--faint`, `--signal-soft`, `--signal-soft-text`, `--working`, `--blocked`, `--done`, `--shadow`, `--focus-ring`, `--radius*`. The bar and the pill reuse `pc-segbar`/`pc-s-*` and `chip pc-chip-*`. The `.board-plans*`, `.board-plan-card*` and `.plan-row-toggle*` rules go. Rows and buttons get `:focus-visible` rings.

## Edge cases

- Selected plan removed or dropped off this board: `plan` is no longer in `plans`, so the panel shows the list (as `Board` already nulls the shown plan).
- A finished plan selected: its card shows Remove in ⋯ and no foot. Its tickets still group.
- A plan not read yet: "Reading the plan…" with "‹ All plans".
- Switching boards: `useBoard.show` clears `plan`, and the panel and Hide done follow the new board's view.
- A dropped ticket counts in no group, and the counts match `progress`.
- A plan with every ticket done and Hide done on: the "Show n done" link only.
- Every theme: tokens only. No hex values.

## Rules

- No todos or partial implementations.
- No comments beyond what is absolutely needed.
- No duplicated logic: one classifier, one card, one menu, one ticket-facts component, one ticket opener.
- Functional style: pure helpers in `plan.ts` and `views.ts`; components compose them.

## Tests (vitest)

- `crew/plan.test.ts`:
  - `standOf` on each case, with `progress` unchanged on the shared fixtures.
  - `planGroups`: grouping, wave order, each `why`, dropped tickets left out.
  - `planNote` on each case.
- `board/order.test.ts` (views):
  - `plans`/`hideDone` read back; garbled values dropped.
  - `plansOpen` and `hidesDone` defaults.
- `board/PlansPanel.test.tsx`: New plan, or why not; the list's cards and notes; finished plans folded, with their dates; Show finished turned off once none is left.
- `crew/plans.e2e.test.tsx`, "a plan's place on its board", rewritten against the panel, keeping each behaviour it covered:
  - The list state: card, counts, note, New plan.
  - Selecting a card sets the Plan select, and "‹ All plans" clears it. The select picks the plan in the panel. A ticket chip selects it.
  - Groups render Doing, Ready, Waiting, Done with why. A row opens its ticket, and expanding shows its facts.
  - Hide done on by default; "Show n done" brings them back; the checkbox toggles.
  - The toggle closes and opens the panel; both preferences persist in `useBoardViews` per board; a selection opens a closed panel (from the DM's Open on board).
  - Pause and Resume; Edit opens the editor; Drop asks; End plan then Remove from ⋯; Change group and the revision shown; Approve and start on a draft.
  - Finished plans fold behind "Show n finished plans" and are read in full only then. A plan that finished meanwhile shows done there.
- Typecheck, lint and the targeted tests clean locally; CI is the full gate.
