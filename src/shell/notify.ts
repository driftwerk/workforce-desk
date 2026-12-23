import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { shownState, waitsOnYou } from "../floor/background";
import { sessionName } from "../groups/names";
import type { PendingApproval, Session, SessionState } from "../hub/types";
import { isCliDialog, isQuestion, terminalAsk, TRUST_TOOL } from "../session/pending";

/** What tells you a session waits on its CLI's own dialog before it starts:
 *  "infra-fix is waiting for you to trust ~/dev/infra". */
const dialogNotification = (name: string, p: PendingApproval): { title: string; body: string } =>
  p.tool === TRUST_TOOL
    ? { title: `${name} is waiting for you to trust ${p.detail}`, body: "Open it to answer in its terminal." }
    : { title: `${name} is waiting for you in its terminal`, body: p.detail };

/** The notification a state change deserves, if any: a session that starts
 *  needing you, or finishes (its background work too), while you're looking
 *  elsewhere. `before` is the state it showed. */
export const notificationFor = (
  before: SessionState | undefined,
  s: Session,
  key: string = s.id,
): { title: string; body: string } | null => {
  const state = shownState(s);
  if (before === undefined || before === state) return null;
  // What its boss has is the boss's to deal with: nothing tells the person.
  if (!waitsOnYou(s) && (state === "blocked" || state === "asking")) return null;
  const name = sessionName(key, s.name, s);
  if (state === "blocked" && s.pending && isCliDialog(s.pending)) return dialogNotification(name, s.pending);
  if (state === "blocked")
    return {
      title: `${name} needs you`,
      body: !s.pending ? "Waiting for an answer" : isQuestion(s.pending) ? terminalAsk(s.pending) : `${s.pending.tool} ${s.pending.detail}`.trim(),
    };
  if (state === "asking" && before !== "blocked") return { title: `${name} needs you`, body: s.asked?.ask ?? "Asked you something" };
  if (state === "done" && (before === "working" || waitsOnYou({ state: before })))
    return { title: `${name} is done`, body: s.lastReply?.split("\n")[0] ?? s.goal };
  return null;
};

let allowed: Promise<boolean> | null = null;

const permission = (): Promise<boolean> =>
  (allowed ??= isPermissionGranted().then((g) => g || requestPermission().then((p) => p === "granted")));

export const notify = async (n: { title: string; body: string }): Promise<void> => {
  if (document.hasFocus() || !(await permission())) return;
  sendNotification(n);
};
