import type { MenuEntry } from "../ui/Menu";
import { levelOf, setLevel } from "../unread/prefs";

/** Notifications, On or Off, for the sessions keyed `keys` together, in the
 *  menu entry `label`: Off, nothing pops up about one, and its row still
 *  shows that it waits on you. Neither is ticked while they differ. */
export const sessionNotifications = (keys: readonly string[], label = "Notifications"): MenuEntry => {
  const places = keys.map((session) => ({ kind: "session" as const, session }));
  const off = places.filter((p) => levelOf(p) === "off").length;
  const choice = (says: string, level: "mine" | "off", on: boolean): MenuEntry => ({
    kind: "item",
    label: `${on ? "✓ " : ""}${says}`,
    onSelect: () => places.forEach((p) => setLevel(p, level)),
  });
  return { kind: "item", label, submenu: () => [choice("On", "mine", off === 0), choice("Off", "off", off === places.length)] };
};
