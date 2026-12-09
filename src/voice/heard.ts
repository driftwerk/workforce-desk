import type { Who } from "./api";

/** How long the chip stays up, in ms. */
export const CHIP_MS = 2000;
/** "Ignored someone" shows at most this often, in ms, so a busy room
 *  doesn't flicker. */
export const SOMEONE_EVERY_MS = 5000;

/** What the chip says, and its tone: the person in the accent's, others
 *  muted. */
export const chip = (who: Who): { text: string; tone: "you" | "someone" } =>
  who === "you"
    ? { text: "Heard you", tone: "you" }
    : { text: "Ignored someone", tone: "someone" };

/** Whether to show `who` heard at `now`, given when someone else was last
 *  shown. */
export const shown = (who: Who, now: number, lastSomeone: number | null): boolean =>
  who === "you" || lastSomeone === null || now - lastSomeone >= SOMEONE_EVERY_MS;
