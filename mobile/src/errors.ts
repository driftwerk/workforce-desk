import { HubError, NO_REASON } from "../../src/hub/client";

/** Whether it never answered, rather than answered no. */
export const unanswered = (e: unknown): boolean => !(e instanceof HubError && e.message);

/** What the hub's refusals mean that it says by a name alone. */
const NAMED: Readonly<Record<string, (who: string) => string>> = {
  already_answered: () => "That was already answered.",
  not_offered: () => "It no longer takes that answer. Look at it in Desk on your computer.",
  not_yours: () => "Only the person it asks can answer it.",
  unauthorized: (who) => `${who} doesn’t know this phone just now. Try again in a moment.`,
  unavailable: (who) => `${who} couldn’t do that just now. Try again in a moment.`,
};

const isName = (message: string): boolean => /^[a-z]+(_[a-z]+)*$/.test(message);

/** What went wrong with something `who` was asked, for the person. */
export const said = (e: unknown, who = "Your computer"): string => {
  if (unanswered(e)) return `${who} didn’t answer. Try again in a moment.`;
  const { message } = e as HubError;
  if (message === NO_REASON) return `${who} couldn’t do that, and didn’t say why.`;
  if (!isName(message)) return message;
  return Object.hasOwn(NAMED, message) ? NAMED[message]!(who) : `${who} couldn’t do that. Try it in Desk on your computer.`;
};
