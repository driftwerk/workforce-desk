import type { Counted, EnrolStep } from "./api";

// What the person reads aloud for Desk to learn and test their voice, and how
// what came of it is said, on their computer and on their phone.

/** What each step of teaching reads: a passage, or short commands said with a
 *  pause between each. */
export const PASSAGES: Record<EnrolStep, string | string[]> = {
  "quiet-close": "Every morning I open Desk and look at the board before anything else. Atlas tells me what failed overnight, and Juno has usually picked up the tickets nobody claimed. I read the summaries, answer the questions waiting for me, and move the cards that are done. Then I make a coffee, sit back, and ask what’s most urgent today.",
  "quiet-far": "When a review comes back with changes, I ask the agent to explain them in plain words. Sometimes the fix is small: a missing test, a name that reads badly, a step that was skipped. Other times it needs a longer talk about what the code should really do. Either way, I’d rather hear it now than find out next week.",
  commands: [
    "What’s on my board today?",
    "Read me the last message.",
    "Stop.",
    "Atlas, what failed overnight?",
    "Move that card to done.",
    "Who’s working on the release?",
    "Remind me at four o’clock.",
    "Say that again, more slowly.",
    "Thanks, that’s all for now.",
  ],
  "room-close": "The office is never quite quiet. Someone is on a call, the printer starts up, and a delivery arrives just as I sit down. Desk should still hear me clearly over all of it. So I talk the way I always do, not louder and not slower, and tell it which tickets to look at first and which can wait until tomorrow.",
  "room-far": "From across the desk I can still ask for what I need. Find the message Sam sent about the invoices, read me the important part, and draft a short, friendly reply. If the meeting moves to the afternoon, put it in my calendar and tell the team. And when the build finishes, let me know whether everything passed, and what didn’t.",
  headset: "With the headset on, my voice sounds a little different, closer and drier. Desk should know it just the same. I ask about the deploy that’s running, which machine it’s on, and how long it has left. If anything goes wrong, I want to hear about it straight away, with a sentence or two on what to do next.",
};

/** What the person reads aloud in a round: short commands, as they'd talk to
 *  Desk, with a pause between each. */
export const ROOM_COMMANDS = [
  "What’s on my board today?",
  "Read me the last message.",
  "Stop.",
  "Atlas, what failed overnight?",
  "Move that card to done.",
  "Who’s working on the release?",
  "Remind me at four o’clock.",
  "Say that again, more slowly.",
  "Open the pull request.",
  "Yes, go ahead.",
  "Thanks, that’s all for now.",
  "Juno, which tickets are unassigned?",
  "How long is the deploy going to take?",
  "No, not that one.",
  "Show me what changed this morning.",
  "Pause the build.",
];

/** A rate as the card says it: 0%, 0.7%, 12%. */
export const percent = (fraction: number): string => {
  const p = fraction * 100;
  if (p === 0) return "0%";
  return `${p < 10 ? Math.round(p * 10) / 10 : Math.round(p)}%`;
};

/** Errors out of trials, with how bad it could still be. */
export const counted = (c: Counted): string =>
  c.trials === 0
    ? "nothing to measure"
    : `${c.errors} of ${c.trials} (${percent(c.errors / c.trials)}, could be up to ${percent(c.upper)})`;

/** The most of what the person says that may be lost where Desk listens only to
 *  them (`desk_voice::reading::MOST_LOST`). */
export const MOST_LOST = 0.1;

/** More errors than either rate of a pass may have (as
 *  `desk_voice::room::LIMIT`). */
export const isOver = (c: Pick<Counted, "errors" | "trials">): boolean =>
  c.trials > 0 && c.errors / c.trials > 0.01;
