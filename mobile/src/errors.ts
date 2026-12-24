import { HubError } from "../../src/hub/client";

/** Whether the computer never answered, rather than answered no. */
export const unanswered = (e: unknown): boolean => !(e instanceof HubError);

/** What went wrong, in words for the person. */
export const said = (e: unknown): string =>
  e instanceof HubError && e.message ? e.message : "Your computer didn’t answer. Try again in a moment.";
