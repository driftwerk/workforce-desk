import { sessionKey } from "../hub/machines";
import type { MuteFor, Session } from "../hub/types";
import type { MenuEntry } from "../ui/Menu";
import { keepsSessionMutes, mutedNow, muteSessions, untilWords } from "./muted";

const LENGTHS: readonly { how: MuteFor; says: string }[] = [
  { how: "hour", says: "Off for 1 hour" },
  { how: "tomorrow", says: "Off until tomorrow" },
  { how: "always", says: "Off until I turn it back on" },
];

/** Notifications for `sessions` together, in the menu entry `label`: On, or
 *  Off for as long as you say. Off, nothing pops up, sounds or is said of
 *  one, on any computer or your phone, and its row still shows that it
 *  waits on you. Nothing is ticked while they differ. One session's offers
 *  its whole project too. */
export const sessionNotifications = (sessions: readonly Session[], label = "Notifications"): MenuEntry => ({
  kind: "item",
  label,
  submenu: () => {
    const muted = sessions.map((s) => mutedNow(sessionKey(s)));
    const all = muted.every((m) => m) ? muted : null;
    const choice = (says: string, how: MuteFor, on: boolean, project = false): MenuEntry => ({
      kind: "item",
      label: `${on ? "✓ " : ""}${says}`,
      onSelect: () => void muteSessions(sessions, how, project),
    });
    const on = choice("On", "off", muted.every((m) => !m));
    if (!keepsSessionMutes()) return [on, choice("Off", "always", !!all)];
    const lasting = !!all?.every((m) => m!.until === null);
    const one = sessions.length === 1 ? muted[0] : null;
    const byProject = one?.by === "project";
    return [
      on,
      ...LENGTHS.map((l) => choice(l.says, l.how, l.how === "always" && lasting && !byProject)),
      ...(sessions.length === 1
        ? [
            { kind: "separator" as const },
            {
              kind: "item" as const,
              label: "Its whole project",
              submenu: (): MenuEntry[] => [
                choice("On", "off", !byProject, true),
                ...LENGTHS.map((l) => choice(l.says, l.how, l.how === "always" && lasting && byProject, true)),
                { kind: "note", text: "Its folder and every worktree and session in it, new ones too." },
              ],
            },
          ]
        : []),
      ...(one ? [{ kind: "note" as const, text: `Off ${byProject ? "with its project " : ""}${untilWords(one.until)}.` }] : []),
    ];
  },
});
