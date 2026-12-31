import { HubError } from "../hub/client";
import { useDesk } from "../hub/store";
import { plainError } from "./plainError";

/** Whether `e` is the hub refusing in words written for the person: what
 *  may be charged, or why it didn't go ahead. */
export const hubsOwnWords = (e: unknown): e is HubError => e instanceof HubError && (e.status === 409 || e.status === 403);

/** An error as the person should read it where the hub's refusals are
 *  written for them: those whole, as they came; any other as `plainError`
 *  says it, which would cut or replace them. */
export const hubSaid = (e: unknown): string => (hubsOwnWords(e) ? e.message : plainError(e));

/** `useDesk`'s `fail`, with the hub's own refusals whole. */
export const failSaid = (e: unknown): void => {
  if (hubsOwnWords(e)) useDesk.setState({ error: { plain: e.message } });
  else useDesk.getState().fail(e);
};
