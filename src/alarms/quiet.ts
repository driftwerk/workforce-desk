import { heldKey } from "../hub/machines";
import { useDesk } from "../hub/store";
import { useNeedsYou } from "../needs/store";
import { mutedNow } from "../session/muted";
import { useSettings } from "../settings/store";
import { bossDriving } from "../unread/bossHeld";
import { dmOf, levelOf } from "../unread/prefs";
import { wroteLately } from "../unread/wrote";
import type { Ringing } from "./alarm";

// What may not pop up or sound, whichever way it came: everything `raise`
// puts up of its own passes here, and what shows is looked at again each
// time one of these switches moves.
//
// - An agent's Off ("Let X notify me", or its Notifications in the sidebar):
//   its notifications, messages, cards and roundups, wherever it says them,
//   the sessions it drives as their boss, and its scheduled jobs' results.
// - "Pop up in Desk" of an agent's, unticked: the same, but for its jobs,
//   which "Pop up X's reminders" says.
// - A room's Off: what is said there.
// - A session's Off, its own or its project's, until it runs out, or your having written to it in the last few minutes:
//   that it needs you, from Desk or from the agent that runs it.
//
// A reminder is yours, not its agent's: it rings whatever its agent's switch
// says, and "Pop up X's reminders" turns it off. So does one rung to try.

/** The key of the agent `r` is of, if it is an agent's. */
const agentOf = (r: Ringing): string | null => {
  if (r.notice) return `${r.notice.hubId}/${r.notice.agentId}`;
  if (r.place?.kind === "dm" || r.place?.kind === "dm-thread") return `${r.place.hub}/${r.place.agent}`;
  // A session it runs says it needs you as one of its own ways to reach you.
  if (r.place?.kind === "session") return bossDriving(r.place.session);
  return r.by ?? (r.kind === "job" ? r.agentKey : null);
};

/** The session `r` is about, by key, if it is about one Desk has. */
const sessionOf = (r: Ringing): string | null => {
  if (r.place?.kind === "session") return r.place.session;
  if (!r.notice) return null;
  const { hubId, needs, open } = r.notice;
  const asks = needs && useNeedsYou.getState().items[hubId]?.find((x) => x.id === needs)?.session;
  return heldKey(useDesk.getState().sessions, asks || (open && "session" in open ? open.session : null));
};

/** Whether `r` may not pop up or sound at `now`. */
export const quieted = (r: Ringing, now = Date.now()): boolean => {
  if (r.trial || r.kind === "reminder") return false;
  const agent = agentOf(r);
  if (agent && levelOf(dmOf(agent)) === "off") return true;
  if (agent && r.kind !== "job" && useSettings.getState().agentNotices[agent]?.ring === false) return true;
  if (r.place && levelOf(r.place) === "off") return true;
  const session = sessionOf(r);
  return !!session && (!!mutedNow(session, now) || wroteLately(session, now));
};
