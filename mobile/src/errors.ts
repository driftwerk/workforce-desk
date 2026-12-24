import { HubError } from "../../src/hub/client";

/** Whether the computer never answered, rather than answered no. */
export const unanswered = (e: unknown): boolean => !(e instanceof HubError && e.message);

/** What the hub's refusals mean that it says by a name alone. */
const NAMED: Readonly<Record<string, string>> = {
  not_offered: "It no longer takes that answer. Look at it in Desk on your computer.",
  not_yours: "Only the person it asks can answer it.",
  unauthorized: "Your computer doesn’t know this phone just now. Try again in a moment.",
  unavailable: "Your computer couldn’t do that just now. Try again in a moment.",
};

const isName = (message: string): boolean => /^[a-z]+(_[a-z]+)*$/.test(message);

export const said = (e: unknown): string => {
  if (unanswered(e)) return "Your computer didn’t answer. Try again in a moment.";
  const { message } = e as HubError;
  return isName(message) ? (NAMED[message] ?? "Your computer couldn’t do that. Try it in Desk there.") : message;
};
