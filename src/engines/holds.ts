import { dayClock } from "../floor/time";
import type { AccountStanding, ModelHold } from "../hub/types";

const MINUTE_MS = 60_000;
/** How long past its end a hold still runs. */
const GRACE_MS = MINUTE_MS;
/** How long one with no end given lasts at most. */
const UNSAID_MS = 7 * 24 * 60 * MINUTE_MS;

/** A model's family as a person reads it: "fable" → "Fable". */
export const familyName = (model: string): string => model.charAt(0).toUpperCase() + model.slice(1);

const endOf = (h: ModelHold): number => (h.said ? Date.parse(h.until) : Math.max(Date.parse(h.until), Date.parse(h.at) + UNSAID_MS));

/** The holds of an account that still run, as its hub counts them: not
 *  over, heard since its last sign-in, and not past their end. */
export const runningHolds = (s: AccountStanding | null | undefined, now: number): ModelHold[] => {
  const since = Math.max(0, ...[s?.signedInAt, s?.modelHoldsFrom].flatMap((t) => (t ? [Date.parse(t)] : [])));
  return (s?.modelHolds ?? []).filter((h) => !h.overAt && Date.parse(h.at) >= since && endOf(h) + GRACE_MS > now);
};

/** "for Fable until Fri 16:00.", or that no end was given (`until` null). */
export const forModel = (model: string, until: string | null, now: number): string =>
  until ? `for ${familyName(model)} until ${dayClock(until, now)}.` : `for ${familyName(model)}. No end was given.`;

/** What an account's row says of the models it is held for; null when none
 *  is running. */
export const holdsText = (s: AccountStanding | null | undefined, now: number): string | null => {
  const holds = runningHolds(s, now);
  if (holds.length === 0) return null;
  const each = holds.map((h) => `Held ${forModel(h.model, h.said ? h.until : null, now)}`).join(" ");
  return `${each} If that's wrong, sign in again. Messages that waited then go in, and may be charged if it was right.`;
};
