# Desk chats stay still while agents think (DW-1048)

Mockups (approved): A one still activity line, B thinking folds into the reply, C a reserved slot for the turn, D a still message box, E a setting.

## Why chats bounce today

1. `TurnCard` (in `AgentTurn`) sits at the end of a DM or thread while a turn runs. It grows a Steps row per tool and is removed the moment the answer starts streaming.
2. `useStayPut` writes `scrollTop = scrollHeight` on every height change while you are at the end, so every grow, shrink and swap drags the chat.
3. The composer changes while busy: Stop is added inside it, Send becomes Queue (another width), and `QueuedMessages` opens inside the form. The textarea narrows, re-wraps and the box grows.

## Where agent turns show

`AgentTurn` has two call sites, which between them are every chat with agent turns:

- `DirectMessage` (`src/rooms/Rooms.tsx`): agent DMs, boss chats, a group's boss conversation, grid panes and the side panel (`inPane`).
- `DmThreadBody` (`src/rooms/DmThread.tsx`): DM threads, and work channels through `ChannelPane`.

Both have their own composer (`DmComposer`, `ThreadComposer`) with Stop, Queue and `QueuedMessages`. Rooms with several agents (`RoomView`) draw their own drafts and are not touched.

## Design

### The setting (E)

`chatActivity: "quiet" | "normal" | "everything"`, default `"normal"`, kept in Desk's settings file like `emoticons`:

- Rust `Settings.chat_activity: String`, `#[serde(default = "default_chat_activity")]`, kept as text so a newer Desk's choice survives.
- `platform.ts` `Settings.chatActivity?`, and in the settings store: the interface, the read fallback, the initial state and the save list. Also `devBridge.ts` and the search words.
- `src/settings/chatActivity.ts` holds the type, the three choices and `activityOf(raw)`, which reads anything unknown as Normal. It is kept apart from `src/chat/activity.ts` so the settings store pulls in nothing of the chat.

Settings → Chat gets "Activity while agents work": three radio cards (Quiet, Normal (Default), Everything) with the mockup's words. Under them, a "Boss chats" line shows the overseer's current working-notes choice, read through `useBossUpdates` and `workingNotesOf`, with "Open <boss>’s Updates ›". That link shows the Updates card beside the boss chat and opens it. The setting is linked, not duplicated.

| Mode | While working | On answer |
|---|---|---|
| Quiet | the line only | nothing extra (Failed + Retry still shows) |
| Normal | the line only | "Thought for 41s · 6 steps ›" chip |
| Everything | the line, plus today's `TurnCard` in the chat inside the reserved slot | the chip |

### Pure logic: `src/chat/activity.ts`

- `ACTIVITY_CHOICES` gives the titles and words for E.
- `lineWords(status, live, steps, now)` gives the words the line shows: the running step's detail or name, "Thinking", "Writing the answer", "Paused", "Waiting for your answer", the stuck headline, or the provider's pause. It never includes a ticking clock, so the live region only hears real changes.
- `lineMeta(live, count, now)` gives "0:33 · Step 5", shown `aria-hidden`.
- `thoughtLabel(done, steps)` gives "Thought for 41s · 6 steps", "Thought for 3s" or "6 steps". It is null when there is nothing to show.
- `stepCount(message)` counts the answer's steps: the hub's kept `steps`, else the `tools` heard live.
- `lastTurn(shown, done)` gives the latest answer and its chip, for the idle line.
- `queueLabel(queue)` gives "2 queued" or "1 waiting" (a paused queue).
- `reserveFloor(paneHeight)` and `reserveOf(reserved, tail)` give the slot's least room and the next `{ reserved, pad }` (C).

### A. `ActivityLine` (`src/chat/ActivityLine.tsx`)

- One row, always mounted and always 40px (`block-size` in CSS), between the chat and the composer in both views. It is the only part that ticks (`useNow`), so neither view re-renders every second.
- Busy: a status dot in the turn's tone, the words, then meta, "Details ›", Pause and Stop. Paused shows Resume alone: Stop has nothing to stop there. Stop also shows while a queue would go, holding it, as the composer's Stop did.
- Idle: "<agent> is ready", and "Last turn: 41s · 6 steps ›" when the last answer has steps (it opens them).
- A boss answering in a thread (`answersIn`) shows "<agent> is answering in a thread", with no Stop here (Stop is in the thread).
- The words cross-fade in place: they are keyed by the text and fade in by opacity only, with no animation under reduced motion. They stay on one line with an ellipsis.
- Accessibility:
  - The row is a `role="group"` labelled "<agent>’s activity".
  - A separate `sr-only` `aria-live="polite"` region announces `"<agent>: <words>"` through `useThrottled` (at most every 4s, and the latest value is always delivered).
  - Every control is a real button.
- "N queued" is a button that opens a popover above the line (absolutely positioned, so nothing moves) holding the existing `QueuedMessages`, where messages can be edited, removed, sent now or resumed. It opens on its own when ↑ in the box asks to edit a queued message (`queues[to].editing`). Escape closes it, and it closes when the queue empties.

### Drawer: `StepsDrawer` (`src/chat/StepsDrawer.tsx`)

- An overlay on the right of `.timeline` (absolute, its own scroll). Opening it never changes the chat's width, so nothing re-wraps.
- It has two sources:
  - `{ kind: "live" }`: `TurnDetails` for the running turn (heartbeat, plan, steps with the session feed, Nudge and Restart step when stuck, setups, footer).
  - `{ kind: "message", id }`: that answer's steps through the existing `Steps` (the hub's kept `steps`, else the tools heard live, through `toolSteps`, which `progressOf` now shares), and its `TurnDone` (time, steps, tokens, cost through `doneParts`) when known.
- Escape and × close it. Focus moves to its heading when it opens. When it closes with focus inside, focus goes back to the control that opened it (taken from the click's `currentTarget`, since a clicked button doesn't take focus in WebKit), or to the chat's box once that control has gone.
- A live drawer closes itself when the turn ends, unless you have used it since it opened (a pointer press or a key inside it). In that case it turns into the answer's steps.
- `useStepsDrawer()` holds the target and the opener per view.

### TurnCard refactor

`TurnDetails` is TurnCard's body (pulse with Nudge/Restart, plan, steps, children, footer), extracted with no change. `TurnCard` = header + `TurnDetails`. The drawer renders `TurnDetails` alone. `TurnCard` drops its own `aria-live` span (the line announces) and its Pause, Stop and Resume (the line holds them). `turnView` (in `turnStatus.ts`) works out status, steps and count once for the card, the details and the line.

`AgentTurn` reads the setting. In Everything mode it renders `TurnCard` as today. In Quiet and Normal it renders only `children` (`PendingSetups`), so setups still show in the chat in every mode.

### B. The chip

`TurnOutcome` keeps Failed + Retry in every mode. Otherwise, outside Quiet, it shows `ThoughtChip`: a button "Thought for 41s · 6 steps ›" that opens the drawer on that message. `DmMessage` passes `stepsInChip` to `Message`, which then leaves out its "What X did" details (the steps still count its setups and proposals). The chip replaces both `TurnDoneLine` and those details, so there is one way to see them. `DmThreadBody` gets `TurnOutcome` too. `TurnDoneLine` becomes `doneParts`, in the drawer's footer.

### C. The reserved slot: `useTurnSlot` (`src/restore/slot.ts`)

The streaming answer renders inside the message list, so the slot is a spacer, not a wrapper:

- The tail is the content after your last message (from its row's bottom to the spacer's top).
- `reserved` starts at `floor` (160px, at most 40% of the pane) when a turn starts and only ratchets up to the tallest tail seen. `pad = reserved − tail` is written straight to the spacer's style. The list's height therefore never drops while the turn is engaged, and `useStayPut`'s write to the end is a no-op until the answer is taller than the slot.
- The slot is engaged while the turn runs, and held afterwards until the spacer is out of sight (IntersectionObserver on the pane). At that point it is released (pad 0, unmounted) without anyone seeing.
- The room starts again when a turn starts (the rising edge of `running`), not when the id of your last message changes. A kept copy taking your message's place under another id must not shrink it, and neither must a message you send into a running boss turn. The id only says where to measure from.
- A boss turn answering you in a thread holds no room in the DM.
- Fitting runs before `stay.keep()` in the same layout effect, and on a ResizeObserver created before `useStayPut`'s, for heights no render changed (images, highlighting).
- Scrolled up, `useStayPut` already holds your place. The pill now reads "↓ N new" when something arrived and "↓ Jump to latest" otherwise.

### D. A still message box

- Stop leaves both composers for the line. Esc in the box still stops.
- The submit button has a fixed inline size (`.composer-send`) wide enough for Send, Queue, Reply and Sending…, so a label change never moves the textarea.
- `QueuedMessages` leaves the form for the line's popover.
- The box grows only with your own text, up to 6 lines, then scrolls inside.

## Edge cases

- Reload mid-turn: the slot engages on the first render.
- No user message in a thread yet: the tail is measured from the list's top.
- A boss's long turn with working notes: the slot holds through it.
- The drawer is open on an answer that an edit sets aside: it closes when the message is gone.
- The line for a disconnected agent says "reconnecting…".
- Panes in a narrow container: the line hides its meta below 520px and keeps 40px.
- Reduced motion: no fade, no pulse ripple (the existing rule).

## Rules for the work

No todos or partial implementations. No comments that aren't absolutely needed. No duplicated code: one line, one drawer, one details body, and one set of pure helpers shared by both views. Colours come only from theme tokens.

## Tests

- `activity.test.ts`: line words for each status (no clock in them), meta, the chip label (time known and unknown, no steps), the queue label, and the reserve math (it never shrinks, resets, and respects the floor).
- `ActivityLine.test.tsx`: the same element and class idle and busy (no height-changing structure); Pause/Stop/Resume wiring; ready text; the queued popover, including opening itself on `editing`; the throttled polite region.
- `calm.test.tsx` (DM):
  - The box's buttons and classes are identical idle and busy, with no Stop in the form and the queue outside the form.
  - Normal shows no turn card while working and shows the chip on the answer, which opens the drawer.
  - Quiet shows no chip; Everything shows the card.
  - The pill reads "↓ 2 new".
- `slot.test.ts`: the hook with ResizeObserver and IntersectionObserver stubbed. The pad keeps the total while the tail shrinks during a turn, is released once out of sight after the turn, and resets on a new message.
- `Chat.test.tsx`: the three modes save, Normal is the default, and the boss link shows when there is an overseer.
- Existing tests that looked for Stop, the queue in the composer, "Done ·" or the TurnCard in Normal move to the new homes.
