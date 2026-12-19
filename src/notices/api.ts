import { hubCall } from "../hub/client";
import type { HubRef } from "../hub/net";

// A person's notifications on an agent's hub: how they want each agent's
// (the mute, quiet hours, limits and copies the hub enforces for every
// computer). A hub that has them says `desk.notices` on its link.

/** What a hub that keeps notifications says on its link. */
export const NOTICES_FEATURE = "desk.notices";

/** Quiet hours in the person's own time, `HH:MM:SS`: from is in them,
 *  until isn't, and they may run over midnight. */
export interface QuietHours {
  from: string;
  until: string;
}

/** How a person wants one agent's notifications, as its hub enforces them. */
export interface NoticePrefs {
  muted: boolean;
  slack_copy: boolean;
  voice_copy: boolean;
  quiet: QuietHours | null;
  quiet_important_through: boolean;
  per_hour: number;
  important_per_hour: number;
  /** The IANA zone the quiet hours are in. */
  time_zone: string | null;
}

/** The most an agent may be let send in an hour, and of those, important. */
export const MAX_PER_HOUR = 60;
export const MAX_IMPORTANT_PER_HOUR = 10;

/** This computer's IANA time zone. */
export const timeZone = (): string | null => Intl.DateTimeFormat().resolvedOptions().timeZone || null;

const prefsPath = (agent: string): string => `/api/desk/agents/${encodeURIComponent(agent)}/notice-prefs`;

/** Your notifications on hub `hub`. */
export const noticesOf = (hub: HubRef) => ({
  /** How you want `agent`'s. */
  prefs: async (agent: string): Promise<NoticePrefs> => (await hubCall<{ prefs: NoticePrefs }>(hub, "GET", prefsPath(agent))).prefs,
  /** Sets all of how you want `agent`'s, in this computer's time zone: how
   *  they stand after, as the hub keeps them. */
  setPrefs: async (agent: string, prefs: NoticePrefs): Promise<NoticePrefs> =>
    (await hubCall<{ prefs: NoticePrefs }>(hub, "PUT", prefsPath(agent), { ...prefs, time_zone: timeZone() })).prefs,
});
